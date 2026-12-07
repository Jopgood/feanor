// Add a project (specs/add-a-project.md): pick a repository, then five steps, each read from live
// data on every visit, so a half-finished setup picks up at the first step that isn't done. Nothing
// about the flow is stored on the server; only "Mark done" for the secret lives in this browser.
// App.tsx loads this page lazily, so libsodium (seal.ts) is only downloaded here.
import { Check, CircleAlert, Copy, ExternalLink, GitPullRequest, Plus, RotateCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SectionHeader } from "@feanor/section-header";
import { StatusBadge, type Tone } from "@feanor/status-badge";
import { EmptyState } from "@/components/blueprint/EmptyState";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
	ApiFailure,
	failed,
	get,
	mergeSetupPr,
	openSetupPr,
	putSecret,
	removeLinks,
	saveLink,
	secretKey,
	type LinearTeams,
	type PermissionGaps,
	type ProjectList,
	type ProjectState,
	type SecretState,
	type SetupState,
	type Step,
} from "@/lib/api";
import { formatHash, projectApi } from "@/lib/route";
import { SECRET_NAMES, sealedSecret, type SecretName } from "@/lib/seal";
import { cn } from "@/lib/utils";

/** A one-off load with a reload: the flow never polls (behavior 6). */
function useLoad<T>(path: string | null) {
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<ApiFailure | null>(null);
	const [loading, setLoading] = useState(false);
	const reload = useCallback(async () => {
		if (!path) return;
		setLoading(true);
		try {
			setData(await get<T>(path));
			setError(null);
		} catch (e) {
			setError(e instanceof ApiFailure ? e : new ApiFailure("api", String(e)));
		} finally {
			setLoading(false);
		}
	}, [path]);
	useEffect(() => {
		setData(null);
		setError(null);
		void reload();
	}, [reload]);
	return { data, error, loading, reload };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The flow's page: the repository list at `#/add`, the steps at `#/add/owner/name`. */
export default function AddProject({ repo, onChanged }: { repo: string | null; onChanged: () => void }) {
	return repo ? <Steps key={repo} repo={repo} onChanged={onChanged} /> : <RepoList />;
}

// ---------- the repository list (behavior 3) ----------

function RepoList() {
	const list = useLoad<ProjectList>("/api/projects");
	const d = list.data;
	// One installation: its settings page adds repositories to it. Otherwise GitHub asks where.
	const addUrl = d ? (d.installations.length === 1 ? d.installations[0]?.settingsUrl : d.installUrl) : null;
	return (
		<div className="space-y-4 p-6">
			<SectionHeader n={1} title="Pick a repository">
				{d && `${d.repos.length} ${d.repos.length === 1 ? "repository" : "repositories"} in ${d.installations.length} ${d.installations.length === 1 ? "installation" : "installations"}`}
			</SectionHeader>
			<div className="flex flex-wrap items-center gap-3">
				<p className="text-sm text-muted-foreground">
					Repositories the Feanor App is installed on. You need admin on a repository to add it.
				</p>
				{addUrl && (
					<Button asChild variant="outline" size="sm" className="ml-auto">
						<a href={addUrl} target="_blank" rel="noreferrer">
							<Plus className="size-4" /> Add repositories on GitHub
						</a>
					</Button>
				)}
			</div>
			{list.error && <StepError error={list.error.message} onRetry={list.reload} />}
			{!d && !list.error && <Loading />}
			{d && d.repos.length === 0 && (
				<EmptyState className="h-40 flex-col gap-2">
					<span>The Feanor App isn't installed on any repository you can reach.</span>
					{d.installUrl && (
						<a className="text-link hover:underline" href={d.installUrl} target="_blank" rel="noreferrer">
							Install it on GitHub
						</a>
					)}
				</EmptyState>
			)}
			{d && d.repos.length > 0 && (
				<Card className="gap-0 overflow-hidden py-0">
					{d.repos.map((r) => {
						const row = (
							<>
								<span className="min-w-0 flex-1 truncate font-mono text-sm">{r.repo}</span>
								{!r.admin && <span className="text-xs text-muted-foreground">Needs admin</span>}
								<StatusBadge tone={r.linked ? "green" : "grey"}>{r.linked ? "Linked" : "Not linked"}</StatusBadge>
							</>
						);
						const cls = "flex items-center gap-3 border-b px-4 py-3 last:border-b-0";
						return r.admin ? (
							<a key={r.repo} href={formatHash({ kind: "add", repo: r.repo })} className={cn(cls, "hover:bg-accent/60")}>
								{row}
							</a>
						) : (
							<div key={r.repo} aria-disabled className={cn(cls, "cursor-not-allowed opacity-50")} title="You need admin on this repository to add it">
								{row}
							</div>
						);
					})}
				</Card>
			)}
		</div>
	);
}

// ---------- the steps (behaviors 4–11) ----------

type Status = "done" | "todo" | "blocked" | "error";
const TONE: Record<Status, { tone: Tone; label: string }> = {
	done: { tone: "green", label: "Done" },
	todo: { tone: "amber", label: "To do" },
	blocked: { tone: "red", label: "Blocked" },
	error: { tone: "red", label: "Error" },
};

const markKey = (repo: string) => `feanor:secret-done:${repo.toLowerCase()}`;
const readMark = (repo: string) => {
	try {
		return localStorage.getItem(markKey(repo)) === "1";
	} catch {
		return false;
	}
};

function Steps({ repo, onChanged }: { repo: string; onChanged: () => void }) {
	const state = useLoad<ProjectState>(projectApi(repo));
	const [marked, setMarked] = useState(() => readMark(repo));
	const [removed, setRemoved] = useState<{ otherOrgLinks: number } | null>(null);
	const s = state.data;
	const shown = repo; // the address's spelling; the API answers in lower case

	if (state.error?.status === 404)
		return (
			<div className="p-6">
				<EmptyState className="h-48 flex-col gap-2">
					<span className="text-sm font-medium text-foreground">Not found or no access</span>
					<span>
						You can add <span className="font-mono">{repo}</span> only when the Feanor App is installed on it and you have admin on it.
					</span>
					<a className="text-link hover:underline" href={formatHash({ kind: "add", repo: null })}>
						Pick another repository
					</a>
				</EmptyState>
			</div>
		);
	if (!s)
		return (
			<div className="p-6">{state.error ? <StepError error={state.error.message} onRetry={state.reload} /> : <Loading />}</div>
		);

	const perms = s.permissions;
	const linked = s.links.length > 0;
	const setup: Status = failed(s.setup) ? "error" : s.setup.done ? "done" : s.setup.pr?.blockers.length ? "blocked" : "todo";
	const secret: Status = failed(s.secret) ? "error" : s.secret.done || marked ? "done" : "todo";
	const statuses: Status[] = ["done", linked ? "done" : "todo", setup, secret];
	const ready = statuses.every((x) => x === "done");
	const current = ready ? 4 : statuses.findIndex((x) => x !== "done");
	const refresh = async () => {
		await state.reload();
		onChanged();
	};

	return (
		<div className="max-w-4xl space-y-4 p-6">
			<div className="flex flex-wrap items-center gap-3">
				<a className="text-sm text-link hover:underline" href={formatHash({ kind: "add", repo: null })}>
					← All repositories
				</a>
				<h1 className="font-mono text-sm font-medium">{shown}</h1>
				<div className="ml-auto flex gap-2">
					<Button variant="outline" size="sm" onClick={() => void state.reload()} disabled={state.loading}>
						{state.loading ? <Spinner /> : <RotateCw className="size-3.5" />} Check again
					</Button>
					{linked && !removed && <RemoveProject repo={shown} links={s.links.length} onRemoved={(r) => { setRemoved(r); void refresh(); }} />}
				</div>
			</div>

			{removed && (
				<Alert>
					<Check />
					<AlertTitle>Removed {shown} from Feanor in this Linear workspace</AlertTitle>
					<AlertDescription>
						<span>
							Its links are deleted. Its <code>.factory/</code>, workflow and secret stay in the repository.{" "}
							{!failed(perms) && (
								<>
									To take the App off the repository,{" "}
									<a className="text-link hover:underline" href={perms.settingsUrl} target="_blank" rel="noreferrer">
										open the installation's settings on GitHub
									</a>
									.
								</>
							)}
						</span>
						{removed.otherOrgLinks > 0 && (
							<span>
								{removed.otherOrgLinks} {removed.otherOrgLinks === 1 ? "link" : "links"} in other Linear workspaces remain.
							</span>
						)}
					</AlertDescription>
				</Alert>
			)}

			<Permissions perms={perms} onRetry={state.reload} />

			<StepCard n={1} title="Repository" status="done" current={current === 0}>
				<p className="text-sm text-muted-foreground">
					The Feanor App is installed on <span className="font-mono text-foreground">{shown}</span>, and you have admin on it.
				</p>
			</StepCard>
			<StepCard n={2} title="Link Linear" status={statuses[1] ?? "todo"} current={current === 1}>
				<LinkStep repo={shown} state={s} onSaved={refresh} />
			</StepCard>
			<StepCard n={3} title="Setup pull request" status={setup} current={current === 2}>
				<SetupStep repo={shown} setup={s.setup} onChanged={refresh} />
			</StepCard>
			<StepCard n={4} title="Claude secret" status={secret} current={current === 3}>
				<SecretStep
					repo={shown}
					secret={s.secret}
					perms={perms}
					marked={marked}
					onMark={(on) => {
						try {
							if (on) localStorage.setItem(markKey(shown), "1");
							else localStorage.removeItem(markKey(shown));
						} catch {}
						setMarked(on);
					}}
					onSaved={refresh}
				/>
			</StepCard>
			<StepCard n={5} title="Done" status={ready ? "done" : "todo"} current={ready}>
				<DoneStep repo={shown} state={s} ready={ready} />
			</StepCard>
		</div>
	);
}

function StepCard({ n, title, status, current, children }: { n: number; title: string; status: Status; current: boolean; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (current) ref.current?.scrollIntoView?.({ block: "nearest" });
	}, [current]);
	return (
		<Card ref={ref} aria-current={current ? "step" : undefined} className={cn("gap-3 px-5 py-4", current && "ring-2 ring-ring/40")}>
			<div className="flex items-center gap-3">
				<span className="font-mono text-xs text-muted-foreground">{String(n).padStart(2, "0")}</span>
				<h2 className="text-sm font-medium">{title}</h2>
				<StatusBadge tone={TONE[status].tone} className="ml-auto">
					{TONE[status].label}
				</StatusBadge>
			</div>
			<div className="space-y-3">{children}</div>
		</Card>
	);
}

function Loading() {
	return (
		<div className="flex items-center gap-2 text-sm text-muted-foreground">
			<Spinner /> Loading…
		</div>
	);
}

/** A step's own error, with Try again; the other steps still render (behavior 13). */
function StepError({ error, onRetry }: { error: string; onRetry: () => unknown }) {
	const [busy, setBusy] = useState(false);
	return (
		<div role="alert" className="flex items-center gap-3 rounded-md border border-status-red-line bg-status-red-wash px-4 py-3 text-sm text-status-red-foreground">
			<CircleAlert className="size-4 shrink-0" />
			<span className="min-w-0 flex-1">{error}</span>
			<Button
				variant="outline"
				size="sm"
				disabled={busy}
				onClick={async () => {
					setBusy(true);
					try {
						await onRetry();
					} finally {
						setBusy(false);
					}
				}}
			>
				{busy ? <Spinner /> : <RotateCw className="size-3.5" />} Try again
			</Button>
		</div>
	);
}

/** Behavior 4: what the installation lacks, with a link to accept it. */
function Permissions({ perms, onRetry }: { perms: Step<PermissionGaps>; onRetry: () => unknown }) {
	if (failed(perms)) return <StepError error={`Couldn't read the App's permissions: ${perms.error}`} onRetry={onRetry} />;
	const required = [...perms.missing, ...perms.events.map((e) => `${e} (event)`)];
	if (required.length)
		return (
			<Alert variant="destructive" className="border-status-red-line bg-status-red-wash text-status-red-foreground">
				<CircleAlert />
				<AlertTitle>The App's installation is missing what Feanor needs</AlertTitle>
				<AlertDescription className="text-status-red-foreground">
					<span>{required.join(", ")}. The steps below may fail until you accept them.</span>
					<a className="font-medium underline" href={perms.settingsUrl} target="_blank" rel="noreferrer">
						Accept the permissions on GitHub
					</a>
				</AlertDescription>
			</Alert>
		);
	if (perms.optional.length)
		return (
			<p className="text-xs text-muted-foreground">
				The App has every required permission. It doesn't have {perms.optional.join(", ")}, so step 4 uses the command line.
			</p>
		);
	return <p className="text-xs text-muted-foreground">The App has every permission Feanor needs.</p>;
}

// ---------- step 2: link Linear (behavior 5) ----------

function LinkStep({ repo, state, onSaved }: { repo: string; state: ProjectState; onSaved: () => Promise<void> }) {
	const org = state.linear.org;
	const teams = useLoad<LinearTeams>(org ? "/api/linear/teams" : null);
	const [team, setTeam] = useState("");
	const [project, setProject] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [move, setMove] = useState<string | null>(null);

	if (!org)
		return (
			<>
				<p className="text-sm text-muted-foreground">Connect your Linear workspace to pick a team or project for {repo}.</p>
				<Button asChild size="sm" className="w-fit">
					<a href="/console/auth/linear">Connect Linear</a>
				</Button>
			</>
		);
	if (teams.error) return <StepError error={teams.error.message} onRetry={teams.reload} />;
	const t = teams.data;
	if (!t) return <Loading />;
	if (!t.installed)
		return (
			<>
				<p className="text-sm text-muted-foreground">Feanor isn't added to this Linear workspace yet.</p>
				<Button asChild size="sm" className="w-fit">
					<a href="/install/linear">Add to Linear</a>
				</Button>
			</>
		);

	const name = (l: { team: string; project: string }) => {
		const tm = t.teams.find((x) => x.id === l.team);
		const pj = tm?.projects.find((p) => p.id === l.project);
		return pj ? `${tm?.name} / ${pj.name}` : (tm?.name ?? l.team);
	};
	const chosen = t.teams.find((x) => x.id === team);

	async function save(confirm: boolean) {
		setBusy(true);
		setError(null);
		try {
			const r = await saveLink(repo, { team, project: project || undefined, confirm: confirm || undefined });
			if ("linkedTo" in r) {
				setMove(r.linkedTo);
				return;
			}
			setMove(null);
			setTeam("");
			setProject("");
			await onSaved();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			{state.links.length > 0 ? (
				<ul className="space-y-1 text-sm">
					{state.links.map((l) => (
						<li key={`${l.team}/${l.project}`} className="flex items-center gap-2">
							<Check className="size-3.5 text-status-green-foreground" /> Linked to <span className="font-medium">{name(l)}</span>
						</li>
					))}
				</ul>
			) : (
				<p className="text-sm text-muted-foreground">Pick the Linear team, or one of its projects, whose issues go to {repo}.</p>
			)}
			<div className="flex flex-wrap items-end gap-2">
				<label className="grid gap-1 text-xs text-muted-foreground">
					Team
					<select className={SELECT} value={team} onChange={(e) => { setTeam(e.target.value); setProject(""); }}>
						<option value="">Choose a team</option>
						{t.teams.map((x) => (
							<option key={x.id} value={x.id}>
								{x.name} ({x.key})
							</option>
						))}
					</select>
				</label>
				<label className="grid gap-1 text-xs text-muted-foreground">
					Project
					<select className={SELECT} value={project} onChange={(e) => setProject(e.target.value)} disabled={!chosen}>
						<option value="">The whole team</option>
						{chosen?.projects.map((p) => (
							<option key={p.id} value={p.id}>
								{p.name}
							</option>
						))}
					</select>
				</label>
				<Button size="sm" disabled={!team || busy} onClick={() => save(false)}>
					{busy && <Spinner />} {state.links.length ? "Add link" : "Save link"}
				</Button>
			</div>
			{error && <p className="text-sm text-status-red-foreground">{error}</p>}
			<Dialog open={move !== null} onOpenChange={(o) => !o && setMove(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Move the link?</DialogTitle>
						<DialogDescription>
							{chosen?.projects.find((p) => p.id === project)?.name ?? chosen?.name} is linked to <span className="font-mono">{move}</span>. Move the link from{" "}
							<span className="font-mono">{move}</span> to <span className="font-mono">{repo}</span>? Its new issues will go to {repo} instead.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button disabled={busy} onClick={() => save(true)}>
							{busy && <Spinner />} Move the link
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

const SELECT =
	"h-8 min-w-48 rounded-md border border-input bg-transparent px-2 text-sm text-foreground shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50";

// ---------- step 3: the setup pull request (behavior 6) ----------

function SetupStep({ repo, setup, onChanged }: { repo: string; setup: Step<SetupState>; onChanged: () => Promise<void> }) {
	const [busy, setBusy] = useState<"open" | "merge" | "check" | null>(null);
	const [error, setError] = useState<string | null>(null);
	if (failed(setup)) return <StepError error={setup.error} onRetry={onChanged} />;

	const kept = setup.files.filter((f) => f.exists);
	const missing = setup.files.filter((f) => !f.exists);
	const pr = setup.pr;

	async function act(kind: "open" | "merge" | "check", run: () => Promise<unknown>) {
		setBusy(kind);
		setError(null);
		try {
			await run();
			await onChanged();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(null);
		}
	}

	return (
		<>
			{setup.done ? (
				<p className="text-sm text-muted-foreground">
					<span className="font-mono">{setup.defaultBranch}</span> has {setup.files.map((f) => f.path).join(" and ")}.
				</p>
			) : pr ? (
				<div className="space-y-3">
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<GitPullRequest className="size-4 text-muted-foreground" />
						<a className="font-medium text-link hover:underline" href={pr.url} target="_blank" rel="noreferrer">
							{pr.title} #{pr.number}
						</a>
						<span className="font-mono text-xs text-muted-foreground">{pr.branch}</span>
						<StatusBadge tone={pr.blockers.length ? "red" : "green"} className="ml-auto">
							{pr.mergeableState}
						</StatusBadge>
					</div>
					{pr.files.map((f) => (
						<FileView key={f.path} title={f.path} note={f.status} content={f.content} />
					))}
					{pr.blockers.length > 0 && (
						<Alert variant="destructive" className="border-status-red-line bg-status-red-wash text-status-red-foreground">
							<CircleAlert />
							<AlertTitle>The merge is blocked</AlertTitle>
							<AlertDescription className="text-status-red-foreground">
								<ul className="list-disc pl-4">
									{pr.blockers.map((b) => (
										<li key={b}>{b}</li>
									))}
								</ul>
								<span>
									Resolve it on{" "}
									<a className="font-medium underline" href={pr.url} target="_blank" rel="noreferrer">
										the pull request
									</a>
									, then check again.
								</span>
							</AlertDescription>
						</Alert>
					)}
					<div className="flex gap-2">
						<Button size="sm" disabled={pr.blockers.length > 0 || busy !== null} onClick={() => act("merge", () => mergeSetupPr(repo, pr.number))}>
							{busy === "merge" && <Spinner />} Merge
						</Button>
						<Button size="sm" variant="outline" disabled={busy !== null} onClick={() => act("check", async () => {})}>
							{busy === "check" ? <Spinner /> : <RotateCw className="size-3.5" />} Check again
						</Button>
					</div>
				</div>
			) : (
				<div className="space-y-2">
					<p className="text-sm text-muted-foreground">
						A pull request adds {missing.map((f) => f.path).join(" and ")} to <span className="font-mono">{setup.defaultBranch}</span>. It never overwrites a file, and you merge it here
						when it is ready.
					</p>
					<Button size="sm" disabled={busy !== null} onClick={() => act("open", () => openSetupPr(repo))}>
						{busy === "open" && <Spinner />} Open the setup pull request
					</Button>
				</div>
			)}
			{error && <p className="text-sm text-status-red-foreground">{error}</p>}
			{!setup.done &&
				kept.map((f) => (
					<div key={f.path} className="space-y-1">
						<p className="text-xs text-muted-foreground">
							<span className="font-mono text-foreground">{f.path}</span> is already on {setup.defaultBranch}: kept as is.
						</p>
						<div className="grid gap-2 md:grid-cols-2">
							<FileView title={`${setup.defaultBranch}: kept as is`} content={f.content} open />
							<FileView title="The template's version" content={f.template} open />
						</div>
					</div>
				))}
		</>
	);
}

function FileView({ title, note, content, open }: { title: string; note?: string; content: string | null; open?: boolean }) {
	return (
		<details open={open} className="min-w-0 rounded-md border">
			<summary className="cursor-pointer px-3 py-1.5 font-mono text-xs">
				{title} {note && <span className="text-muted-foreground">({note})</span>}
			</summary>
			<pre className="max-h-64 overflow-auto border-t bg-muted/40 px-3 py-2 font-mono text-[11px] leading-relaxed">{content ?? "(not readable)"}</pre>
		</details>
	);
}

// ---------- step 4: the Claude secret (behavior 7) ----------

function SecretStep({
	repo,
	secret,
	perms,
	marked,
	onMark,
	onSaved,
}: {
	repo: string;
	secret: Step<SecretState>;
	perms: Step<PermissionGaps>;
	marked: boolean;
	onMark: (on: boolean) => void;
	onSaved: () => Promise<void>;
}) {
	const [name, setName] = useState<SecretName>("CLAUDE_CODE_OAUTH_TOKEN");
	const [value, setValue] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	if (failed(secret)) return <StepError error={secret.error} onRetry={onSaved} />;

	const command = `gh secret set ${name} --repo ${repo}`;
	const settingsUrl = failed(perms) ? null : perms.settingsUrl;

	async function save() {
		setBusy(true);
		setError(null);
		try {
			const sealed = await sealedSecret(name, value, await secretKey(repo));
			setValue(""); // cleared once the sealed value is on its way
			await putSecret(repo, sealed);
			await onSaved();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}

	if (secret.done)
		return (
			<p className="text-sm text-muted-foreground">
				<span className="font-mono text-foreground">{secret.present.join(" and ")}</span> {secret.present.length === 1 ? "is" : "are"} set on {repo}.
			</p>
		);

	return (
		<>
			{secret.writable ? (
				<div className="space-y-2">
					<p className="text-sm text-muted-foreground">
						Paste a Claude token. Your browser seals it with the repository's public key, so the Feanor Worker only sees ciphertext.
					</p>
					<div className="flex flex-wrap items-end gap-2">
						<label className="grid gap-1 text-xs text-muted-foreground">
							Name
							<select className={SELECT} value={name} onChange={(e) => setName(e.target.value as SecretName /* the options are SECRET_NAMES */)}>
								{SECRET_NAMES.map((n) => (
									<option key={n}>{n}</option>
								))}
							</select>
						</label>
						<label className="grid min-w-64 flex-1 gap-1 text-xs text-muted-foreground">
							Value
							<Input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} placeholder="sk-ant-…" />
						</label>
						<Button size="sm" disabled={!value.trim() || busy} onClick={save}>
							{busy && <Spinner />} Seal and save
						</Button>
					</div>
					{error && <p className="text-sm text-status-red-foreground">{error}</p>}
				</div>
			) : (
				<div className="space-y-2">
					<Alert>
						<CircleAlert />
						<AlertTitle>The App can't set secrets on {repo}</AlertTitle>
						<AlertDescription>
							<span>
								It doesn't have the Secrets permission
								{settingsUrl && (
									<>
										{" "}
										(
										<a className="text-link hover:underline" href={settingsUrl} target="_blank" rel="noreferrer">
											accept it on GitHub
										</a>
										)
									</>
								)}
								. Set the secret from the command line, then mark this step done.
							</span>
						</AlertDescription>
					</Alert>
					<CommandLine command={command} />
					{marked ? (
						<div className="flex items-center gap-3 text-sm text-muted-foreground">
							<Check className="size-4 text-status-green-foreground" /> Marked done in this browser.
							<Button variant="ghost" size="sm" onClick={() => onMark(false)}>
								Undo
							</Button>
						</div>
					) : (
						<Button size="sm" variant="outline" onClick={() => onMark(true)}>
							<Check className="size-3.5" /> Mark done
						</Button>
					)}
				</div>
			)}
			{secret.writable && (
				<details className="text-sm">
					<summary className="cursor-pointer text-muted-foreground">Prefer the command line?</summary>
					<div className="mt-2">
						<CommandLine command={command} />
					</div>
				</details>
			)}
		</>
	);
}

function CommandLine({ command }: { command: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<div className="flex items-center gap-2 rounded-md border bg-muted/40 py-1 pr-1 pl-3">
			<code className="min-w-0 flex-1 truncate font-mono text-xs">{command}</code>
			<Button
				variant="ghost"
				size="sm"
				aria-label="Copy the command"
				onClick={async () => {
					await navigator.clipboard?.writeText(command).catch(() => {});
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				}}
			>
				{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
			</Button>
		</div>
	);
}

// ---------- step 5: done (behavior 8) ----------

function DoneStep({ repo, state, ready }: { repo: string; state: ProjectState; ready: boolean }) {
	const teams = useLoad<LinearTeams>(ready && state.linear.org ? "/api/linear/teams" : null);
	if (!ready) return <p className="text-sm text-muted-foreground">Finish the steps above, and {repo} is ready.</p>;
	const where = state.links.map((l) => {
		const tm = teams.data?.teams.find((x) => x.id === l.team);
		const pj = tm?.projects.find((p) => p.id === l.project);
		return pj ? pj.name : (tm?.name ?? "your Linear team");
	});
	return (
		<div className="space-y-2 text-sm">
			<p className="font-medium">{repo} is ready.</p>
			<p className="text-muted-foreground">
				Mention or assign Feanor on an issue in <span className="text-foreground">{where.join(", ") || "your Linear team"}</span>.
			</p>
			<div className="flex gap-2">
				<Button asChild size="sm">
					<a href="https://linear.app" target="_blank" rel="noreferrer">
						Open Linear <ExternalLink className="size-3.5" />
					</a>
				</Button>
				<Button asChild size="sm" variant="outline">
					<a href={formatHash({ kind: "repo", repo, view: "tasks", issue: null })}>Open {repo} in the console</a>
				</Button>
			</div>
		</div>
	);
}

// ---------- remove a project (behavior 11) ----------

function RemoveProject({ repo, links, onRemoved }: { repo: string; links: number; onRemoved: (r: { otherOrgLinks: number }) => void }) {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
				<Trash2 className="size-3.5" /> Remove project
			</Button>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Remove {repo}?</DialogTitle>
					<DialogDescription>
						This deletes its {links} {links === 1 ? "link" : "links"} to Linear in this workspace, so new issues stop going to it. It doesn't touch the repository: its{" "}
						<code>.factory/</code>, workflow and secret stay. Removing the App from the repository is done on GitHub.
					</DialogDescription>
				</DialogHeader>
				{error && <p className="text-sm text-status-red-foreground">{error}</p>}
				<DialogFooter>
					<DialogClose asChild>
						<Button variant="outline">Cancel</Button>
					</DialogClose>
					<Button
						variant="destructive"
						disabled={busy}
						onClick={async () => {
							setBusy(true);
							setError(null);
							try {
								const r = await removeLinks(repo);
								setOpen(false);
								onRemoved(r);
							} catch (e) {
								setError(message(e));
							} finally {
								setBusy(false);
							}
						}}
					>
						{busy && <Spinner />} Remove project
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
