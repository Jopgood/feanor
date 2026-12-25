import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { repoParams } from "@/lib/routes";

/** The last step: the ready state, and where to ask for the first task. `connected` names the integrations the repository has. */
export function DoneStep({ repo, connected, ready }: { repo: string; connected: string[]; ready: boolean }) {
	if (!ready) return <p className="text-sm text-muted-foreground">Finish the setup pull request and the Claude secret, and {repo} is ready.</p>;
	return (
		<div className="space-y-2 text-sm">
			<p className="font-medium">{repo} is ready.</p>
			<p className="text-muted-foreground">
				Ask for the first task with New task in the console, or put the <code>factory</code> label on a GitHub issue
				{connected.length > 0 && `, or mention or assign Feanor on an issue in ${connected.join(" or ")}`}.
			</p>
			<div className="flex gap-2">
				<Button asChild size="sm">
					<Link to="/r/$owner/$name/tasks" params={repoParams(repo)}>
						Open {repo} in the console
					</Link>
				</Button>
				<Button asChild size="sm" variant="outline">
					<Link to="/r/$owner/$name/integrations" params={repoParams(repo)}>
						Integrations
					</Link>
				</Button>
			</div>
		</div>
	);
}
