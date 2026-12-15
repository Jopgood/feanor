// Add a project (specs/add-a-project.md): pick a repository, then five steps, each read from live
// data on every visit, so a half-finished setup picks up at the first step that isn't done. Nothing
// about the flow is stored on the server; only "Mark done" for the secret lives in this browser.
// App.tsx loads this page lazily, so libsodium (seal.ts) is only downloaded here.
// The steps themselves are in components/add-project/; this view reads the state and wires them.
// Each step's action invalidates the state it changed (src/data/projects.ts), so it reads again.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { DoneStep } from "@/components/add-project/DoneStep";
import { LinkStep } from "@/components/add-project/LinkStep";
import { Loading } from "@/components/add-project/Loading";
import { NotFound } from "@/components/add-project/NotFound";
import { PermissionsAlert } from "@/components/add-project/PermissionsAlert";
import { RemovedAlert } from "@/components/add-project/RemovedAlert";
import { RemoveProject } from "@/components/add-project/RemoveProject";
import { RepoList } from "@/components/add-project/RepoList";
import { SecretStep } from "@/components/add-project/SecretStep";
import { SetupStep } from "@/components/add-project/SetupStep";
import type { StepStatus } from "@/components/add-project/status";
import { StepCard } from "@/components/add-project/StepCard";
import { StepError } from "@/components/add-project/StepError";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { failure } from "@/data/client";
import { failed, invalidateProject, projectQuery } from "@/data/projects";
import { Link } from "@tanstack/react-router";
import { readSecretMark, writeSecretMark } from "@/lib/secret-mark";

/** The flow's page: the repository list at `/add`, the steps at `/add/owner/name`. */
export default function AddProject({ repo }: { repo: string | null }) {
	return repo ? <Steps key={repo} repo={repo} /> : <RepoList />;
}

/** Behaviors 4–11: the five steps for one repository. */
function Steps({ repo }: { repo: string }) {
	const client = useQueryClient();
	const state = useQuery(projectQuery(repo));
	const error = failure(state.error);
	const reload = () => state.refetch();
	const [marked, setMarked] = useState(() => readSecretMark(repo));
	const [removed, setRemoved] = useState<{ otherOrgLinks: number } | null>(null);
	const s = state.data;
	const shown = repo; // the address's spelling; the API answers in lower case

	if (error?.status === 404) return <NotFound repo={repo} />;
	if (!s) return <div className="p-6">{error ? <StepError error={error.message} onRetry={reload} /> : <Loading />}</div>;

	const perms = s.permissions;
	const linked = s.links.length > 0;
	const setup: StepStatus = failed(s.setup) ? "error" : s.setup.done ? "done" : s.setup.pr?.blockers.length ? "blocked" : "todo";
	const secret: StepStatus = failed(s.secret) ? "error" : s.secret.done || marked ? "done" : "todo";
	const statuses: StepStatus[] = ["done", linked ? "done" : "todo", setup, secret];
	const ready = statuses.every((x) => x === "done");
	const current = ready ? 4 : statuses.findIndex((x) => x !== "done");
	// Read every step again, and the lists a step can change.
	const refresh = () => invalidateProject(client, repo);

	return (
		<div className="max-w-4xl space-y-4 p-6">
			<div className="flex flex-wrap items-center gap-3">
				<Link className="text-sm text-link hover:underline" to="/add">
					← All repositories
				</Link>
				<h1 className="font-mono text-sm font-medium">{shown}</h1>
				<div className="ml-auto flex gap-2">
					<Button variant="outline" size="sm" onClick={() => void reload()} disabled={state.isFetching}>
						{state.isFetching ? <Spinner /> : <RotateCw className="size-3.5" />} Check again
					</Button>
					{linked && !removed && (
						<RemoveProject
							repo={shown}
							links={s.links.length}
							onRemoved={setRemoved}
						/>
					)}
				</div>
			</div>

			{removed && <RemovedAlert repo={shown} otherOrgLinks={removed.otherOrgLinks} settingsUrl={failed(perms) ? null : perms.settingsUrl} />}

			<PermissionsAlert perms={perms} onRetry={reload} />

			<StepCard n={1} title="Repository" status="done" current={current === 0}>
				<p className="text-sm text-muted-foreground">
					The Feanor App is installed on <span className="font-mono text-foreground">{shown}</span>, and you have admin on it.
				</p>
			</StepCard>
			<StepCard n={2} title="Link Linear" status={statuses[1] ?? "todo"} current={current === 1}>
				<LinkStep repo={shown} state={s} />
			</StepCard>
			<StepCard n={3} title="Setup pull request" status={setup} current={current === 2}>
				<SetupStep repo={shown} setup={s.setup} onCheck={refresh} />
			</StepCard>
			<StepCard n={4} title="Claude secret" status={secret} current={current === 3}>
				<SecretStep
					repo={shown}
					secret={s.secret}
					perms={perms}
					marked={marked}
					onMark={(on) => {
						writeSecretMark(shown, on);
						setMarked(on);
					}}
					onRetry={refresh}
				/>
			</StepCard>
			<StepCard n={5} title="Done" status={ready ? "done" : "todo"} current={ready}>
				<DoneStep repo={shown} state={s} ready={ready} />
			</StepCard>
		</div>
	);
}
