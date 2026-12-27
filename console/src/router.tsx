// The console's routes (specs/console-router.md), code-based: the addresses JOP-134 set
// (specs/console-state.md, Routing), matched and built by TanStack Router. The logic the route
// options call is in `src/lib/routes.ts`, where Node tests reach it.
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { createRootRouteWithContext, createRoute, createRouter, redirect, useParams } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { ActivityPage } from "@/components/app/ActivityPage";
import { apiError, Banner } from "@/components/app/Banner";
import { Loading } from "@/components/app/Loading";
import { Shell } from "@/components/app/Shell";
import { failure } from "@/data/client";
import { useRepos } from "@/data/repos";
import { allTasksQuery } from "@/data/tasks";
import { useLost, useReport } from "@/hooks/use-repos";
import { prefetchRepo, prefetchTask, prefetchTrace } from "@/data/prefetch";
import { queryClient } from "@/lib/query-client";
import { fromHash, githubNames, issueNumber, parseSearch, repoKey, type Scope, stringifySearch, traceId, type View } from "@/lib/routes";
import { ActivitySearch, QuerySearch } from "@/lib/schemas/search";
import { AllRepos, NoAccess, NoRepos } from "@/views/AllRepos";
import { RepoActivity, RepoAutomations, RepoBlueprint, RepoIntegrations, RepoLayout, RepoReviews, RepoRuns, RepoTasks, RepoTrace } from "@/views/Repo";

// Add a project loads on its own, with libsodium, so the other views' bundle doesn't grow.
const AddProject = lazy(() => import("@/views/AddProject"));

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
	/** Where a route is, for the sidebar, header and switcher (`useWhere`). */
	interface StaticDataRouteOption {
		scope?: Scope;
		view?: View;
		/** The page's name in the header, for a page that isn't one of the views. */
		crumb?: string;
	}
}

/** An address that matches no route: today's "Not found or no access", naming no repository. */
function NotFoundPage() {
	useLost();
	return <NoAccess repo={null} />;
}

/** What every route's options get: the app's query client, for the loaders' prefetches. */
interface RouterContext {
	queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
	component: Shell,
	// Behavior 2: an address that matches no route, inside the sidebar shell.
	notFoundComponent: NotFoundPage,
	// Behavior 6: an old `#/…` link (from Linear, bookmarks) moves to its path before the first page.
	beforeLoad: ({ location }) => {
		if (location.pathname !== "/") return;
		const moved = fromHash(location.hash);
		if (moved) throw redirect({ href: moved, replace: true });
	},
});

const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	beforeLoad: () => {
		throw redirect({ to: "/all", replace: true });
	},
});

/** The empty repository list's page. */
function NoReposPage() {
	return (
		<div className="p-6">
			<NoRepos />
		</div>
	);
}

/** `/all`: tasks across every visible repository that are waiting, running or failed. */
function AllTasksPage() {
	const { repos, error } = useRepos();
	const all = useQuery(allTasksQuery());
	const allError = failure(all.error);
	useReport({ waiting: 0, offline: allError?.kind === "offline", noAccess: false });
	return (
		<>
			<Banner failure={apiError(allError, error)} />
			{repos?.length === 0 && !all.data ? (
				<NoReposPage />
			) : all.data && repos ? (
				<AllRepos data={all.data} repos={repos} refresh={all.refetch} />
			) : (
				!all.error && <Loading />
			)}
		</>
	);
}

/** `/all/activity`: every visible repository's activity. */
function AllActivityPage() {
	const { repos, error } = useRepos();
	return (
		<>
			<Banner failure={apiError(error)} />
			{repos?.length === 0 ? <NoReposPage /> : repos ? <ActivityPage repo={null} repos={repos} /> : !error && <Loading />}
		</>
	);
}

const allRoute = createRoute({ getParentRoute: () => rootRoute, path: "/all", staticData: { scope: "all", view: "tasks" }, component: AllTasksPage });

const allActivityRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/all/activity",
	staticData: { scope: "all", view: "activity" },
	validateSearch: ActivitySearch,
	component: AllActivityPage,
});

/** Add a project, for the repository in the address or the list. */
function AddPage({ repo }: { repo: string | null }) {
	return (
		<Suspense fallback={<Loading />}>
			<AddProject repo={repo} />
		</Suspense>
	);
}

const addRoute = createRoute({ getParentRoute: () => rootRoute, path: "/add", staticData: { scope: "add" }, component: () => <AddPage repo={null} /> });

const addRepoRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/add/$owner/$name",
	params: { parse: githubNames },
	staticData: { scope: "add" },
	component: function AddRepo() {
		const params = useParams({ from: "/add/$owner/$name" });
		return <AddPage repo={repoKey(params)} />;
	},
});

const repoRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/r/$owner/$name",
	params: { parse: githubNames },
	staticData: { scope: "repo" },
	// Behavior 13: start the repository's requests before its views mount, without waiting for them.
	loader: ({ context, params }) => prefetchRepo(context.queryClient, repoKey(params)),
	component: RepoLayout,
});

const repoIndexRoute = createRoute({
	getParentRoute: () => repoRoute,
	path: "/",
	beforeLoad: ({ params }) => {
		throw redirect({ to: "/r/$owner/$name/tasks", params, replace: true });
	},
});

// The task route is a child of Tasks, so opening a task keeps the list mounted.
const tasksRoute = createRoute({ getParentRoute: () => repoRoute, path: "tasks", staticData: { scope: "repo", view: "tasks" }, component: RepoTasks });

const taskRoute = createRoute({
	getParentRoute: () => tasksRoute,
	path: "$issue",
	params: { parse: issueNumber, stringify: ({ issue }) => ({ issue: String(issue) }) },
	staticData: { scope: "repo", view: "tasks" },
	loader: ({ context, params }) => prefetchTask(context.queryClient, repoKey(params), params.issue),
});

// The task's Activity tab, a child of the task, so its loader and the list above it stay.
const taskActivityRoute = createRoute({
	getParentRoute: () => taskRoute,
	path: "activity",
	staticData: { scope: "repo", view: "tasks" },
	validateSearch: ActivitySearch,
});

const blueprintRoute = createRoute({ getParentRoute: () => repoRoute, path: "blueprint", staticData: { scope: "repo", view: "blueprint" }, component: RepoBlueprint });

const automationsRoute = createRoute({ getParentRoute: () => repoRoute, path: "automations", staticData: { scope: "repo", view: "automations" }, component: RepoAutomations });

const runsRoute = createRoute({ getParentRoute: () => repoRoute, path: "runs", staticData: { scope: "repo", view: "runs" }, component: RepoRuns });

// The period is in the query, which nuqs reads and writes.
const reviewsRoute = createRoute({ getParentRoute: () => repoRoute, path: "reviews", staticData: { scope: "repo", view: "reviews" }, validateSearch: QuerySearch, component: RepoReviews });

const integrationsRoute = createRoute({ getParentRoute: () => repoRoute, path: "integrations", staticData: { scope: "repo", view: "integrations" }, component: RepoIntegrations });

const repoActivityRoute = createRoute({
	getParentRoute: () => repoRoute,
	path: "activity",
	staticData: { scope: "repo", view: "activity" },
	validateSearch: ActivitySearch,
	component: RepoActivity,
});

// One stage run's trace. The span, search and "Errors only" are in the query, which nuqs reads and writes.
const traceRoute = createRoute({
	getParentRoute: () => repoRoute,
	path: "traces/$trace",
	params: { parse: traceId },
	staticData: { scope: "repo", crumb: "Trace" },
	validateSearch: QuerySearch,
	loader: ({ context, params }) => prefetchTrace(context.queryClient, repoKey(params), params.trace),
	component: RepoTrace,
});

const routeTree = rootRoute.addChildren([
	indexRoute,
	allRoute,
	allActivityRoute,
	addRoute,
	addRepoRoute,
	repoRoute.addChildren([
		repoIndexRoute,
		tasksRoute.addChildren([taskRoute.addChildren([taskActivityRoute])]),
		repoActivityRoute,
		blueprintRoute,
		automationsRoute,
		runsRoute,
		reviewsRoute,
		integrationsRoute,
		traceRoute,
	]),
]);

export const router = createRouter({
	routeTree,
	context: { queryClient },
	// The loaders only start queries; TanStack Query decides what is fresh, so the router keeps no data of its own.
	defaultPreloadStaleTime: 0,
	// Every unmatched address shows the root's page, inside the shell.
	notFoundMode: "root",
	// Plain strings, spelled as nuqs spells them: the router never re-encodes the Activity filters.
	parseSearch,
	stringifySearch,
});
