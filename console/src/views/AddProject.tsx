// Add a project (specs/add-a-project.md): pick a repository, then its steps, each read from live
// data on every visit, so a half-finished setup picks up at the first step that isn't done. Nothing
// about the flow is stored on the server; only "Mark done" for the secret lives in this browser.
// Connecting an integration is optional (specs/integrations.md, behavior 3), so it comes last, and
// skipping it only moves on.
// App.tsx loads this page lazily, so libsodium (seal.ts) is only downloaded here.
// The steps themselves are in components/add-project/; this view reads the state and wires them.
// Each step's action invalidates the state it changed (src/data/projects.ts), so it reads again.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { ConnectStep } from "@/components/add-project/ConnectStep";
import { DoneStep } from "@/components/add-project/DoneStep";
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
import { Recommended } from "@/components/integrations/Recommended";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { failure } from "@/data/client";
import { connectionsQuery, integrationsQuery } from "@/data/integrations";
import { failed, invalidateProject, projectQuery } from "@/data/projects";
import { Link } from "@tanstack/react-router";
import { readSecretMark, writeSecretMark } from "@/lib/secret-mark";

/** The flow's page: the repository list at `/add`, the steps at `/add/owner/name`. */
export default function AddProject({ repo }: { repo: string | null }) {
	return repo ? <Steps key={repo} repo={repo} /> : <RepoList />;
}

/** Behaviors 4–11: the steps for one repository. */
function Steps({ repo }: { repo: string }) {
	const client = useQueryClient();
	const state = useQuery(projectQuery(repo));
	const error = failure(state.error);
	const available = useQuery(integrationsQuery());
	const connections = useQuery(connectionsQuery(repo));
	const reload = () => Promise.all([state.refetch(), available.refetch(), connections.refetch()]);
	const [marked, setMarked] = useState(() => readSecretMark(repo));
	const [removed, setRemoved] = useState<{ others: number } | null>(null);
	const [skipped, setSkipped] = useState(false);
	const s = state.data;
	const shown = repo; // the address's spelling; the API answers in lower case

	if (error?.status === 404) return <NotFound repo={repo} />;
	if (!s) return <div className="p-6">{error ? <StepError error={error.message} onRetry={reload} /> : <Loading />}</div>;

	const perms = s.permissions;
	const mine = connections.data?.connections ?? [];
	// Linear, when this relay has it. The other integrations are on the Integrations page.
	const recommended = available.data?.integrations.filter((i) => i.recommended && i.connectable) ?? [];
	const has = (name: string) => mine.some((c) => c.integration === name) || (connections.data?.others[name] ?? 0) > 0;
	const connectError = failure(available.error ?? connections.error);
	const setup: StepStatus = failed(s.setup) ? "error" : s.setup.done ? "done" : s.setup.pr?.blockers.length ? "blocked" : "todo";
	const secret: StepStatus = failed(s.secret) ? "error" : s.secret.done || marked ? "done" : "todo";
	const ready = setup === "done" && secret === "done";
	const optional = (name: string): StepStatus => (has(name) ? "done" : skipped ? "skipped" : "optional");
	const open = recommended.some((i) => optional(i.name) === "optional");
	const current = setup !== "done" ? "setup" : secret !== "done" ? "secret" : open ? "connect" : "done";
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
					<Button variant="outline" size="sm" onClick={() => void reload()} disabled={state.isFetching || connections.isFetching}>
						{state.isFetching || connections.isFetching ? <Spinner /> : <RotateCw className="size-3.5" />} Check again
					</Button>
					{mine.length > 0 && !removed && (
						<RemoveProject
							repo={shown}
							connections={mine.length}
							onRemoved={setRemoved}
						/>
					)}
				</div>
			</div>

			{removed && <RemovedAlert repo={shown} others={removed.others} settingsUrl={failed(perms) ? null : perms.settingsUrl} />}

			<PermissionsAlert perms={perms} onRetry={reload} />

			<StepCard n={1} title="Repository" status="done" current={false}>
				<p className="text-sm text-muted-foreground">
					The Feanor App is installed on <span className="font-mono text-foreground">{shown}</span>, and you have admin on it.
				</p>
			</StepCard>
			<StepCard n={2} title="Setup pull request" status={setup} current={current === "setup"}>
				<SetupStep repo={shown} setup={s.setup} onCheck={refresh} />
			</StepCard>
			<StepCard n={3} title="Claude secret" status={secret} current={current === "secret"}>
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
			{connectError && <StepError error={connectError.message} onRetry={() => Promise.all([available.refetch(), connections.refetch()])} />}
			{connections.data &&
				recommended.map((i, n) => (
					<StepCard key={i.name} n={4 + n} title={`Connect ${i.displayName}`} badge={<Recommended />} status={optional(i.name)} current={current === "connect"}>
						<ConnectStep repo={shown} integration={i} connected={connections.data} skipped={skipped} onSkip={() => setSkipped(true)} />
					</StepCard>
				))}
			<StepCard n={4 + recommended.length} title="Done" status={ready ? "done" : "todo"} current={current === "done"}>
				<DoneStep repo={shown} connected={recommended.filter((i) => has(i.name)).map((i) => i.displayName)} ready={ready} />
			</StepCard>
		</div>
	);
}
