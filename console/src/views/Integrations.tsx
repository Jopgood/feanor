// The Integrations page (specs/integrations.md, behavior 7): what this relay can connect a repository
// to, what it is connected to, and connecting, changing and disconnecting. The console and GitHub are
// always on. An integration that can post events also has them chosen here (behavior 6).
import { useQuery } from "@tanstack/react-query";
import { SectionHeader } from "@feanor/section-header";
import { StatusBadge } from "@feanor/status-badge";
import { StepError } from "@/components/add-project/StepError";
import { Loading } from "@/components/app/Loading";
import { ConnectAccount } from "@/components/integrations/ConnectAccount";
import { ConnectForm } from "@/components/integrations/ConnectForm";
import { ConnectionItem } from "@/components/integrations/ConnectionItem";
import { Others } from "@/components/integrations/Others";
import { Recommended } from "@/components/integrations/Recommended";
import { Card } from "@/components/ui/card";
import { ItemGroup } from "@/components/ui/item";
import { failure } from "@/data/client";
import { type Connections, connectionsQuery, type Integration, integrationsQuery } from "@/data/integrations";
import { abilities } from "@/lib/connections";

export function Integrations({ repo }: { repo: string }) {
	const available = useQuery(integrationsQuery());
	const connected = useQuery(connectionsQuery(repo));
	const error = failure(available.error ?? connected.error);
	const d = available.data;
	const c = connected.data;
	return (
		<div className="max-w-4xl space-y-4 p-6">
			<SectionHeader n={1} title="Integrations">
				Where people ask for work in this repository, answer, and hear about it
			</SectionHeader>
			{error && <StepError error={error.message} onRetry={() => Promise.all([available.refetch(), connected.refetch()])} />}
			{!error && (!d || !c) && <Loading />}
			{d && c && (
				<>
					{!c.manage && <p className="text-sm text-muted-foreground">You need admin on {repo} to change its integrations.</p>}
					{/* What can be connected first, and the recommended one before the others. */}
					{[...d.integrations]
						.sort((a, b) => Number(b.connectable) - Number(a.connectable) || Number(b.recommended) - Number(a.recommended))
						.map((i) => (
							<IntegrationCard key={i.name} repo={repo} integration={i} connected={c} />
						))}
				</>
			)}
		</div>
	);
}

function IntegrationCard({ repo, integration: i, connected }: { repo: string; integration: Integration; connected: Connections }) {
	const mine = connected.connections.filter((c) => c.integration === i.name);
	const others = connected.others[i.name] ?? 0;
	const on = !i.connectable || mine.length + others > 0;
	return (
		<Card className="gap-3 px-5 py-4">
			<div className="flex flex-wrap items-center gap-3">
				<h2 className="text-sm font-medium">{i.displayName}</h2>
				{i.recommended && <Recommended />}
				<StatusBadge tone={on ? "green" : "grey"} className="ml-auto">
					{!i.connectable ? "Always on" : on ? "Connected" : "Not connected"}
				</StatusBadge>
			</div>
			<p className="text-sm text-muted-foreground">{abilities(i.can).join(" · ")}</p>
			{mine.length > 0 && (
				<ItemGroup className="gap-2">
					{mine.map((c) => (
						<ConnectionItem key={`${c.account} ${c.scope}`} repo={repo} integration={i} connection={c} manage={connected.manage} />
					))}
				</ItemGroup>
			)}
			<Others count={others} name={i.displayName} />
			{i.connectable && connected.manage && (i.accounts.length ? <ConnectForm repo={repo} integration={i} submit={mine.length ? "Add" : "Connect"} /> : <ConnectAccount integration={i} />)}
		</Card>
	);
}
