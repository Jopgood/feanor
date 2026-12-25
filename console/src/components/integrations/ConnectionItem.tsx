import { useState } from "react";
import { errorText } from "@/components/add-project/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { type Connection, type Integration, useDisconnect } from "@/data/integrations";
import { direction, eventNames, scopeName } from "@/lib/connections";
import { ConnectForm } from "./ConnectForm";

/** One connection: its scope, what it is connected as and its output events, with Change and Disconnect for those who may. */
export function ConnectionItem({ repo, integration, connection: c, manage }: { repo: string; integration: Integration; connection: Connection; manage: boolean }) {
	const [changing, setChanging] = useState(false);
	const [asking, setAsking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const disconnect = useDisconnect(repo);
	const account = integration.accounts.find((a) => a.account === c.account);
	const name = scopeName(account, c.scope);

	return (
		<Item variant="outline" size="sm">
			<ItemContent>
				<ItemTitle>
					{name} <Badge variant="secondary">{direction(c)}</Badge>
				</ItemTitle>
				<ItemDescription>
					{account?.name ?? c.account} · Output events: {c.outputEvents.length ? eventNames(c.outputEvents) : "none"}
				</ItemDescription>
			</ItemContent>
			{manage && !changing && (
				<ItemActions>
					<Button size="sm" variant="outline" onClick={() => setChanging(true)}>
						Change
					</Button>
					<Button size="sm" variant="danger" onClick={() => setAsking(true)}>
						Disconnect
					</Button>
				</ItemActions>
			)}
			{changing && (
				<ItemFooter className="flex-col items-start">
					<ConnectForm repo={repo} integration={integration} change={c} submit="Save" onSaved={() => setChanging(false)} onCancel={() => setChanging(false)} />
				</ItemFooter>
			)}
			<Dialog open={asking} onOpenChange={setAsking}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Disconnect {name}?</DialogTitle>
						<DialogDescription>
							{c.input && (
								<>
									New requests there stop starting tasks in {repo}. Tasks already started keep running. Once nothing in this {integration.displayName} account is connected to {repo}, their questions are asked
									and answered only in the console.{" "}
								</>
							)}
							{c.outputEvents.length > 0 && <>It gets no more events from {repo}.</>}
						</DialogDescription>
					</DialogHeader>
					{error && <p className="text-sm text-status-red-foreground">{error}</p>}
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button
							variant="destructive"
							disabled={disconnect.isPending}
							onClick={async () => {
								setError(null);
								try {
									await disconnect.mutateAsync(c);
									setAsking(false);
								} catch (e) {
									setError(errorText(e));
								}
							}}
						>
							{disconnect.isPending && <Spinner />} Disconnect
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</Item>
	);
}
