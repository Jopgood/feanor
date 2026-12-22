import { CircleAlert, GitPullRequest, RotateCw } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@feanor/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { failed, type SetupFile, type SetupPullRequest, type SetupState, type Step, useMergeSetupPr, useOpenSetupPr } from "@/data/projects";
import { FileView } from "./FileView";
import { errorText } from "./status";
import { StepError } from "./StepError";

type Action = "open" | "merge" | "check";

/** Step 3 (behavior 6): open the setup pull request, see its files and blockers, then merge it here. */
export function SetupStep({ repo, setup, onCheck }: { repo: string; setup: Step<SetupState>; onCheck: () => Promise<unknown> }) {
	const [busy, setBusy] = useState<Action | null>(null);
	const [error, setError] = useState<string | null>(null);
	// Opening and merging invalidate the repository's state and the lists (specs/data-access-layer.md, behavior 12).
	const openSetupPr = useOpenSetupPr(repo);
	const mergeSetupPr = useMergeSetupPr(repo);
	if (failed(setup)) return <StepError error={setup.error} onRetry={onCheck} />;

	const kept = setup.files.filter((f) => f.exists);
	const missing = setup.files.filter((f) => !f.exists);
	const pr = setup.pr;

	async function act(kind: Action, run: () => Promise<unknown>) {
		setBusy(kind);
		setError(null);
		try {
			await run();
		} catch (e) {
			setError(errorText(e));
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
				<PullRequest pr={pr} busy={busy} onMerge={() => act("merge", () => mergeSetupPr.mutateAsync(pr.number))} onCheck={() => act("check", onCheck)} />
			) : (
				<div className="space-y-2">
					<p className="text-sm text-muted-foreground">
						A pull request adds {missing.map((f) => f.path).join(" and ")} to <span className="font-mono">{setup.defaultBranch}</span>. It never overwrites a file, and you merge it here
						when it is ready.
					</p>
					<Button size="sm" disabled={busy !== null} onClick={() => act("open", () => openSetupPr.mutateAsync())}>
						{busy === "open" && <Spinner />} Open the setup pull request
					</Button>
				</div>
			)}
			{error && <p className="text-sm text-status-red-foreground">{error}</p>}
			{!setup.done && kept.map((f) => <KeptFile key={f.path} file={f} branch={setup.defaultBranch} />)}
		</>
	);
}

function PullRequest({ pr, busy, onMerge, onCheck }: { pr: SetupPullRequest; busy: Action | null; onMerge: () => void; onCheck: () => void }) {
	return (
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
				<Button size="sm" disabled={pr.blockers.length > 0 || busy !== null} onClick={onMerge}>
					{busy === "merge" && <Spinner />} Merge
				</Button>
				<Button size="sm" variant="outline" disabled={busy !== null} onClick={onCheck}>
					{busy === "check" ? <Spinner /> : <RotateCw className="size-3.5" />} Check again
				</Button>
			</div>
		</div>
	);
}

/** A file already on the default branch: the setup pull request leaves it, so show it beside the template. */
function KeptFile({ file: f, branch }: { file: SetupFile; branch: string }) {
	return (
		<div className="space-y-1">
			<p className="text-xs text-muted-foreground">
				<span className="font-mono text-foreground">{f.path}</span> is already on {branch}: kept as is.
			</p>
			<div className="grid gap-2 md:grid-cols-2">
				<FileView title={`${branch}: kept as is`} content={f.content} open />
				<FileView title="The template's version" content={f.template} open />
			</div>
		</div>
	);
}
