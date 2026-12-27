// The console's query keys (specs/data-access-layer.md): every TanStack Query key comes from here,
// so a mutation invalidates exactly what it changed. A repository is keyed in lower case, as
// GitHub names match without regard to case, so the address's spelling and the API's share a key.

const lower = (repo: string) => repo.toLowerCase();

export const keys = {
	/** `GET /api/me`. */
	me: () => ["me"] as const,
	/** `GET /api/repos`. */
	repos: () => ["repos"] as const,
	tasks: {
		/** `GET /api/tasks?scope=all`. */
		all: () => ["tasks", "all"] as const,
	},
	/** One repository's data, under `/api/repos/owner/name`. */
	repo: (repo: string) => ({
		all: () => ["repo", lower(repo)] as const,
		tasks: () => ["repo", lower(repo), "tasks"] as const,
		/** A task's detail (its steps). */
		task: (issue: number) => ["repo", lower(repo), "task", issue] as const,
		/** A task's pull request. */
		pr: (issue: number) => ["repo", lower(repo), "task", issue, "pr"] as const,
		/** A task's findings, their outcomes and the review comments. */
		taskReviews: (issue: number) => ["repo", lower(repo), "task", issue, "reviews"] as const,
		/** A task's timeline: its activity, oldest first. */
		activity: (issue: number) => ["repo", lower(repo), "task", issue, "activity"] as const,
		/** A run trace and its spans. */
		trace: (id: string) => ["repo", lower(repo), "trace", id] as const,
		/** A trace's full transcript. */
		transcript: (id: string) => ["repo", lower(repo), "trace", id, "transcript"] as const,
		/** The review measures of the last `days` days, or of all time (`null`). */
		reviews: (days: number | null) => ["repo", lower(repo), "reviews", days ?? "all"] as const,
		/** The review measures of every period. */
		allReviews: () => ["repo", lower(repo), "reviews"] as const,
		runs: () => ["repo", lower(repo), "runs"] as const,
		blueprint: () => ["repo", lower(repo), "blueprint"] as const,
		automations: () => ["repo", lower(repo), "automations"] as const,
		/** The integrations' scopes connected to it. */
		connections: () => ["repo", lower(repo), "connections"] as const,
		/** Which images New task takes. */
		uploads: () => ["repo", lower(repo), "uploads"] as const,
	}),
	projects: {
		/** `GET /api/projects`. */
		list: () => ["projects", "list"] as const,
		/** `GET /api/projects/owner/name`: every Add a project step's state. */
		project: (repo: string) => ["projects", "repo", lower(repo)] as const,
	},
	/** `GET /api/integrations`. */
	integrations: () => ["integrations"] as const,
	/** The Activity table's pages for one repository, or every visible one (`null`). */
	activity: (repo: string | null) => ["activity", repo === null ? "all" : lower(repo)] as const,
	/** The open watchdog flags of one repository, or every visible one (`null`), for the sidebar's badge. */
	openFlags: (repo: string | null) => ["open-flags", repo === null ? "all" : lower(repo)] as const,
};
