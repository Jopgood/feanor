import { Check } from "lucide-react";
import { ConnectAccount } from "@/components/integrations/ConnectAccount";
import { ConnectForm } from "@/components/integrations/ConnectForm";
import { Others } from "@/components/integrations/Others";
import { Button } from "@/components/ui/button";
import type { Connections, Integration } from "@/data/integrations";
import { scopeName } from "@/lib/connections";

/** The optional step (specs/integrations.md, behavior 3): connect a recommended integration, or skip it. It can be connected later on the Integrations page. */
export function ConnectStep({ repo, integration: i, connected, skipped, onSkip }: { repo: string; integration: Integration; connected: Connections; skipped: boolean; onSkip: () => void }) {
	const mine = connected.connections.filter((c) => c.integration === i.name);
	const others = connected.others[i.name] ?? 0;
	return (
		<>
			{mine.length > 0 && (
				<ul className="space-y-1 text-sm">
					{mine.map((c) => (
						<li key={`${c.account} ${c.scope}`} className="flex items-center gap-2">
							<Check className="size-3.5 text-status-green-foreground" /> Connected to{" "}
							<span className="font-medium">
								{scopeName(
									i.accounts.find((a) => a.account === c.account),
									c.scope,
								)}
							</span>
						</li>
					))}
				</ul>
			)}
			<Others count={others} name={i.displayName} />
			{mine.length === 0 && (
				<p className="text-sm text-muted-foreground">
					Ask for work and answer questions in {i.displayName}. Without it, {repo} works from the console and GitHub issues, and you can connect it later on the repository's Integrations page.
				</p>
			)}
			{i.accounts.length ? <ConnectForm repo={repo} integration={i} submit={mine.length ? "Add" : "Connect"} /> : <ConnectAccount integration={i} />}
			{mine.length + others === 0 && !skipped && (
				<Button size="sm" variant="outline" onClick={onSkip}>
					Skip
				</Button>
			)}
		</>
	);
}
