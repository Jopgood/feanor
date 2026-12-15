// The `/r/$owner/$name` layout route and its views (specs/console-router.md): the access check,
// the case rewrite, the repository's polls and banner, and the view below them.
import { getRouteApi, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { ActivityPage } from "@/components/app/ActivityPage";
import { apiError, Banner } from "@/components/app/Banner";
import { Loading } from "@/components/app/Loading";
import { useRepos, useReport, useShell } from "@/hooks/use-repos";
import { useWhere } from "@/hooks/use-where";
import type { ApiFailure, Automation, Blueprint, RunRow, Task } from "@/lib/api";
import { repoApi } from "@/lib/api-paths";
import { type Poll, usePoll } from "@/lib/poll";
import { findRepo, repoKey, repoParams } from "@/lib/routes";
import { NoAccess } from "@/views/AllRepos";
import { Tasks } from "@/views/Tasks";
import { Automations, BlueprintView, Runs } from "@/views/Tables";

const route = getRouteApi("/r/$owner/$name");

/** What the layout hands its views: the repository, as the API spells it, and its polls. */
interface RepoData {
	repo: string;
	tasks: Poll<{ tasks: Task[] }>;
	runs: Poll<{ runs: RunRow[] }>;
	blueprint: Poll<Blueprint>;
	automations: Poll<{ automations: Automation[] }>;
	setActionError: (e: ApiFailure | null) => void;
}

const RepoContext = createContext<RepoData | null>(null);

function useRepo(): RepoData {
	const data = useContext(RepoContext);
	if (!data) throw new Error("A repository view rendered outside /r/$owner/$name");
	return data;
}

/**
 * Loading until the repository list arrives, then "Not found or no access" when the address names
 * a repository that isn't in it, or whose calls answer 404 (hidden since), else the view.
 */
export function RepoLayout() {
	const params = route.useParams();
	const { repos, error: listError } = useRepos();
	const { view } = useWhere();
	const navigate = useNavigate();
	const repo = repos ? findRepo(repos, params.owner, params.name) : null;
	const [actionError, setActionError] = useState<ApiFailure | null>(null);

	// Behavior 4: the address takes the API's spelling, with no history entry, keeping the view,
	// task number and query.
	useEffect(() => {
		if (repo && repo !== repoKey(params)) void navigate({ to: ".", params: (p) => ({ ...p, ...repoParams(repo) }), search: true, hash: true, replace: true });
	}, [repo, params, navigate]);

	// Every view reads the repository in the address, never a constant.
	const at = (...rest: string[]) => (repo ? repoApi(repo, ...rest) : null);
	const tasks = usePoll<{ tasks: Task[] }>(at("tasks"));
	const runs = usePoll<{ runs: RunRow[] }>(at("runs"));
	const blueprint = usePoll<Blueprint>(at("blueprint"));
	const automations = usePoll<{ automations: Automation[] }>(at("automations"));
	const scoped = [tasks, runs, blueprint, automations];

	useEffect(() => setActionError(null), [repo, view]);

	// A repository hidden after the list loaded answers 404 on its own routes.
	const hidden = scoped.some((p) => p.error?.status === 404);
	const noAccess = repos !== null && (!repo || hidden);
	useReport({
		waiting: tasks.data?.tasks.filter((t) => t.status === "waiting").length ?? 0,
		offline: scoped.some((p) => p.error?.kind === "offline"),
		noAccess,
	});

	// The Activity view loads its own rows; its banner is the repository list's.
	const active = view === "activity" || !view ? null : { tasks, runs, blueprint, automations }[view];
	const banner = actionError ?? apiError(active?.error ?? null, listError);

	if (noAccess) return <NoAccess repo={repoKey(params)} />;
	if (!repo) {
		return (
			<>
				<Banner failure={banner} />
				<Loading />
			</>
		);
	}
	return (
		<RepoContext.Provider value={{ repo, tasks, runs, blueprint, automations, setActionError }}>
			<Banner failure={banner} />
			<Outlet />
		</RepoContext.Provider>
	);
}

/** A poll's view, Loading until its first answer, nothing when it failed (the banner says why). */
function Polled<T>({ poll, children }: { poll: Poll<T>; children: (data: T) => ReactNode }) {
	if (poll.data) return children(poll.data);
	return poll.error ? null : <Loading />;
}

/** Tasks, with the task in the address (`/tasks/9`) open. */
export function RepoTasks() {
	const { repo, tasks, setActionError } = useRepo();
	const { issue } = useParams({ strict: false });
	const { query } = useShell();
	const navigate = useNavigate();
	return (
		<Polled poll={tasks}>
			{(d) => (
				<Tasks
					key={repo}
					repo={repo}
					tasks={d.tasks}
					query={query}
					refresh={tasks.refresh}
					selected={issue ?? null}
					onSelect={(n) => void navigate({ to: "/r/$owner/$name/tasks/$issue", params: { ...repoParams(repo), issue: n } })}
					onError={setActionError}
				/>
			)}
		</Polled>
	);
}

export function RepoActivity() {
	const { repo } = useRepo();
	const { repos } = useRepos();
	return <ActivityPage repo={repo} repos={repos ?? []} />;
}

export function RepoBlueprint() {
	const { blueprint } = useRepo();
	return <Polled poll={blueprint}>{(bp) => <BlueprintView bp={bp} />}</Polled>;
}

export function RepoAutomations() {
	const { automations } = useRepo();
	return <Polled poll={automations}>{(d) => <Automations automations={d.automations} />}</Polled>;
}

export function RepoRuns() {
	const { repo, runs } = useRepo();
	const navigate = useNavigate();
	return (
		<Polled poll={runs}>
			{(d) => <Runs runs={d.runs} onOpenTask={(n) => void navigate({ to: "/r/$owner/$name/tasks/$issue", params: { ...repoParams(repo), issue: n } })} />}
		</Polled>
	);
}
