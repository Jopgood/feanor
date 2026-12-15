import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { linearTeamsQuery, type ProjectState } from "@/data/projects";
import { Link } from "@tanstack/react-router";
import { repoParams } from "@/lib/routes";

/** Step 5 (behavior 8): the ready state, and where to mention Feanor. */
export function DoneStep({ repo, state, ready }: { repo: string; state: ProjectState; ready: boolean }) {
	const teams = useQuery({ ...linearTeamsQuery(), enabled: ready && state.linear.org !== null });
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
					<Link to="/r/$owner/$name/tasks" params={repoParams(repo)}>
						Open {repo} in the console
					</Link>
				</Button>
			</div>
		</div>
	);
}
