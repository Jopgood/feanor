import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorText } from "@/components/add-project/status";
import { StepError } from "@/components/add-project/StepError";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { type Connection, type Integration, useConnect } from "@/data/integrations";
import { keys } from "@/data/keys";
import { scopeName, splitScope } from "@/lib/connections";

/** The inner select's value for a whole outer scope: Radix select items can't have an empty value. */
const WHOLE = "whole";

/**
 * Picks what an integration sends to the repository: an account, a scope and, inside it, one of its
 * children. With `change`, it replaces that connection's scope. Taking a scope from another
 * repository asks first. Add a project's step and the Integrations page share it.
 */
export function ConnectForm({
	repo,
	integration: i,
	change,
	submit,
	onSaved,
	onCancel,
}: {
	repo: string;
	integration: Integration;
	change?: Connection;
	/** The button's text. */
	submit: string;
	onSaved?: () => void;
	onCancel?: () => void;
}) {
	const client = useQueryClient();
	const connect = useConnect(repo);
	const busy = connect.isPending;
	const id = useId();
	const [name, setName] = useState(change?.account ?? i.accounts[0]?.account ?? "");
	const account = i.accounts.find((a) => a.account === name) ?? i.accounts[0];
	const [{ scope, child }, setChosen] = useState(() => (change ? splitScope(account, change.scope) : { scope: "", child: "" }));
	const [error, setError] = useState<string | null>(null);
	const [move, setMove] = useState<string | null>(null);
	const names = i.scopeNames ?? { scope: "Scope", child: "Within it", whole: "All of it" };

	if (!account) return null;
	if (account.error) return <StepError error={account.error} onRetry={() => client.invalidateQueries({ queryKey: keys.integrations() })} />;
	const chosen = account.scopes.find((s) => s.id === scope);
	const picked = child || scope;

	async function save(confirm: boolean) {
		if (!account) return;
		setError(null);
		try {
			const { linkedTo } = await connect.mutateAsync({ integration: i.name, account: account.account, scope: picked, replaces: change?.scope, confirm: confirm || undefined });
			if (linkedTo !== null) return setMove(linkedTo);
			setMove(null);
			setChosen({ scope: "", child: "" });
			onSaved?.();
		} catch (e) {
			setMove(null);
			setError(errorText(e));
		}
	}

	return (
		<>
			<div className="flex flex-wrap items-end gap-2">
				{i.accounts.length > 1 && (
					<Field className="w-auto gap-1">
						<FieldLabel htmlFor={`${id}-account`} className="text-xs text-muted-foreground">
							Account
						</FieldLabel>
						<Select
							value={account.account}
							disabled={change !== undefined}
							onValueChange={(v) => {
								setName(v);
								setChosen({ scope: "", child: "" });
							}}
						>
							<SelectTrigger id={`${id}-account`} size="sm" className="min-w-40">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{i.accounts.map((a) => (
									<SelectItem key={a.account} value={a.account}>
										{a.name ?? a.account}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
				)}
				<Field className="w-auto gap-1">
					<FieldLabel htmlFor={`${id}-scope`} className="text-xs text-muted-foreground">
						{names.scope}
					</FieldLabel>
					<Select value={scope} onValueChange={(v) => setChosen({ scope: v, child: "" })}>
						<SelectTrigger id={`${id}-scope`} size="sm" className="min-w-48">
							<SelectValue placeholder={`Choose a ${names.scope.toLowerCase()}`} />
						</SelectTrigger>
						<SelectContent>
							{account.scopes.map((s) => (
								<SelectItem key={s.id} value={s.id}>
									{s.name}
									{s.key && ` (${s.key})`}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
				<Field className="w-auto gap-1">
					<FieldLabel htmlFor={`${id}-child`} className="text-xs text-muted-foreground">
						{names.child}
					</FieldLabel>
					<Select value={child || WHOLE} onValueChange={(v) => setChosen({ scope, child: v === WHOLE ? "" : v })} disabled={!chosen}>
						<SelectTrigger id={`${id}-child`} size="sm" className="min-w-48">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={WHOLE}>{names.whole}</SelectItem>
							{chosen?.children.map((c) => (
								<SelectItem key={c.id} value={c.id}>
									{c.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
				<Button size="sm" disabled={!picked || picked === change?.scope || busy} onClick={() => save(false)}>
					{busy && <Spinner />} {submit}
				</Button>
				{onCancel && (
					<Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
						Cancel
					</Button>
				)}
			</div>
			{error && <FieldError>{error}</FieldError>}
			<Dialog open={move !== null} onOpenChange={(o) => !o && setMove(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Move {scopeName(account, picked)}?</DialogTitle>
						<DialogDescription>
							It is connected to <span className="font-mono">{move}</span>. New requests there will go to <span className="font-mono">{repo}</span> instead.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button disabled={busy} onClick={() => save(true)}>
							{busy && <Spinner />} Move it here
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
