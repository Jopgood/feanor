// The `/r/$owner/$name` layout route and its views (specs/console-router.md): the access check,
// the case rewrite, the repository's polls and banner, and the view below them.
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { getRouteApi, Outlet, useMatch, useNavigate, useParams } from "@tanstack/react-router";
import { createContext, lazy, type ReactNode, Suspense, useContext, useEffect, useState } from "react";
import { ActivityPage } from "@/components/app/ActivityPage";
import { apiError, Banner } from "@/components/app/Banner";
import { Loading } from "@/components/app/Loading";
import { type AutomationList, automationsQuery, type Blueprint, blueprintQuery } from "@/data/blueprint";
import { type ApiFailure, failure } from "@/data/client";
import { useRepos } from "@/data/repos";
import { type RunList, runsQuery } from "@/data/runs";
import { type TaskList, tasksQuery } from "@/data/tasks";
import { useReport, useShell } from "@/hooks/use-repos";
import { useWhere } from "@/hooks/use-where";
import { findRepo, repoKey, repoParams } from "@/lib/routes";
import { NoAccess } from "@/views/AllRepos";
import { Integrations } from "@/views/Integrations";
import { Reviews } from "@/views/Reviews";
import { Tasks } from "@/views/Tasks";
import { Automations, BlueprintView, Runs } from "@/views/Tables";

// The trace page loads on its own, so the other views' bundle doesn't grow.
const Trace = lazy(() => import("@/views/Trace").then((m) => ({ default: m.Trace })));

const route = getRouteApi("/r/$owner/$name");

/** What the layout hands its views: the repository, as the API spells it, and its polls. */
interface RepoData {
	repo: string;
	tasks: UseQueryResult<TaskList>;
	runs: UseQueryResult<RunList>;
	blueprint: UseQueryResult<Blueprint>;
	automations: UseQueryResult<AutomationList>;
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

	// Every view reads the repository in the address, never a constant. Each query is keyed by it,
	// so another repository's data never shows here (behavior 10); none runs until the list has it.
	const enabled = repo !== null;
	const at = repo ?? repoKey(params);
	const tasks = useQuery({ ...tasksQuery(at), enabled });
	const runs = useQuery({ ...runsQuery(at), enabled });
	const blueprint = useQuery({ ...blueprintQuery(at), enabled });
	const automations = useQuery({ ...automationsQuery(at), enabled });
	const scoped = [tasks, runs, blueprint, automations].map((q) => failure(q.error));

	useEffect(() => setActionError(null), [repo, view]);

	// A repository hidden after the list loaded answers 404 on its own routes.
	const hidden = scoped.some((e) => e?.status === 404);
	const noAccess = repos !== null && (!repo || hidden);
	useReport({
		waiting: tasks.data?.tasks.filter((t) => t.status === "waiting").length ?? 0,
		offline: scoped.some((e) => e?.kind === "offline"),
		noAccess,
	});

	// Activity, Reviews and Integrations load their own data; their banner is the repository list's.
	const active = view === "activity" || view === "reviews" || view === "integrations" || !view ? null : { tasks, runs, blueprint, automations }[view];
	const banner = actionError ?? apiError(failure(active?.error ?? null), listError);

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
function Polled<T>({ poll, children }: { poll: UseQueryResult<T>; children: (data: T) => ReactNode }) {
	if (poll.data) return children(poll.data);
	return poll.error ? null : <Loading />;
}

/** Tasks, with the task in the address (`/tasks/9`) open, on its Activity tab at `/tasks/9/activity`. */
export function RepoTasks() {
	const { repo, tasks, setActionError } = useRepo();
	const { issue } = useParams({ strict: false });
	const activity = useMatch({ from: "/r/$owner/$name/tasks/$issue/activity", shouldThrow: false }) !== undefined;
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
					selected={issue ?? null}
					tab={activity ? "activity" : "overview"}
					// Another task opens on the same tab, without this one's filters.
					onSelect={(n) =>
						void navigate({ to: activity ? "/r/$owner/$name/tasks/$issue/activity" : "/r/$owner/$name/tasks/$issue", params: { ...repoParams(repo), issue: n } })
					}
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

/** How the repository's reviews turned out. */
export function RepoReviews() {
	const { repo } = useRepo();
	return <Reviews key={repo} repo={repo} />;
}

/** What the repository is connected to. Another repository starts afresh. */
export function RepoIntegrations() {
	const { repo } = useRepo();
	return <Integrations key={repo} repo={repo} />;
}

/** One stage run's trace (`/traces/<id>`). Another trace starts afresh. */
export function RepoTrace() {
	const { repo, tasks } = useRepo();
	const { trace } = useParams({ from: "/r/$owner/$name/traces/$trace" });
	return (
		<Suspense fallback={<Loading />}>
			<Trace key={`${repo}/${trace}`} repo={repo} id={trace} tasks={tasks.data?.tasks ?? []} />
		</Suspense>
	);
}
