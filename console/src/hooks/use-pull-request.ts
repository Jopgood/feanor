import { useQuery } from "@tanstack/react-query";
import { get, type PullRequestView } from "@/lib/api";
import { repoApi } from "@/lib/api-paths";

/** The pull request for a task, when there is one; `null` while loading, without a task, or when GitHub can't say. */
export function usePullRequest(repo: string | null, issue: number | null) {
	const pr = useQuery({
		queryKey: ["activity-pr", repo, issue],
		queryFn: () => get<PullRequestView>(repoApi(repo ?? "", "tasks", issue ?? 0, "pr")),
		enabled: repo !== null && issue !== null,
		staleTime: 5 * 60_000,
		// No pull request link is the answer when GitHub can't say; asking again won't change it.
		retry: false,
	});
	return pr.data?.pr ?? null;
}
