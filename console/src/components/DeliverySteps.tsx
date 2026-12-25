import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { StatusBadge as ToneBadge } from "@feanor/status-badge";
import { StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { type ApiFailure, failure } from "@/data/client";
import { type DeliveryStep, taskQuery, useStartStep } from "@/data/steps";
import { repoParams } from "@/lib/routes";

/**
 * The delivery steps under a task whose spec has several (specs/integrations.md, behavior 9): each is a
 * task of its own, started here once the step before has merged. A task without any shows nothing.
 */
export function DeliverySteps({ repo, issue, onError }: { repo: string; issue: number; onError: (e: ApiFailure | null) => void }) {
	const { data } = useQuery(taskQuery(repo, issue));
	const start = useStartStep(repo, issue);
	if (!data?.delivery.length) return null;

	async function begin(step: number) {
		onError(null);
		try {
			await start.mutateAsync(step);
		} catch (e) {
			onError(failure(e));
		}
	}

	return (
		<>
			<Separator />
			<section className="p-5" aria-label="Delivery steps">
				<h3 className="mb-1 text-sm font-semibold">Delivery steps</h3>
				<p className="mb-3 text-sm text-muted-foreground">Each step is a task of its own, with its own pull request.</p>
				<ItemGroup className="gap-2">
					{data.delivery.map((s) => (
						<Item key={s.issue} variant="outline" size="sm" role="listitem">
							<span className="font-mono text-xs text-muted-foreground">{s.step}</span>
							<ItemContent>
								<ItemTitle>
									<Title repo={repo} step={s} />
									{s.status ? <StatusBadge status={s.status} /> : s.pr?.merged ? null : <ToneBadge tone="grey">Not started</ToneBadge>}
									{s.pr?.merged && <ToneBadge tone="green">Merged</ToneBadge>}
								</ItemTitle>
								<ItemDescription className="flex flex-wrap gap-x-2">
									<Out href={s.url}>#{s.issue}</Out>
									{s.origin?.url && s.origin.url !== s.url && (
										<>
											· <Out href={s.origin.url}>{s.origin.label}</Out>
										</>
									)}
									{s.pr && (
										<>
											· <Out href={s.pr.url}>Pull request #{s.pr.number}</Out>
										</>
									)}
									{s.blocked && <span>· {s.blocked}</span>}
								</ItemDescription>
							</ItemContent>
							{(s.startable || s.blocked) && (
								<ItemActions>
									<Button size="sm" variant={s.startable ? "blue" : "outline"} disabled={!s.startable || start.isPending} title={s.blocked ?? undefined} aria-label={`Start step ${s.step}`} onClick={() => begin(s.step)}>
										{start.isPending && start.variables === s.step && <Spinner />} Start step
									</Button>
								</ItemActions>
							)}
						</Item>
					))}
				</ItemGroup>
			</section>
		</>
	);
}

/** Its page here once it has started; before that it isn't a task yet. */
function Title({ repo, step }: { repo: string; step: DeliveryStep }) {
	if (!step.status) return <>{step.title}</>;
	return (
		<Link className="hover:underline" to="/r/$owner/$name/tasks/$issue" params={{ ...repoParams(repo), issue: step.issue }}>
			{step.title}
		</Link>
	);
}

function Out({ href, children }: { href: string; children: ReactNode }) {
	return (
		<a className="hover:underline" href={href} target="_blank" rel="noreferrer">
			{children}
		</a>
	);
}
