import { lazy, Suspense } from "react";
import { Loading } from "./Loading";

// The Activity view and the data-table blocks load on their own, so the other views' bundle doesn't grow.
const Activity = lazy(() => import("@/views/Activity").then((m) => ({ default: m.Activity })));

/** The Activity view, filling the page below the header. */
export function ActivityPage({ repo, repos }: { repo: string | null; repos: readonly string[] }) {
	return (
		<Suspense fallback={<Loading />}>
			<div className="min-h-0 flex-1 *:h-full">
				<Activity key={repo ?? "all"} repo={repo} repos={repos} />
			</div>
		</Suspense>
	);
}
