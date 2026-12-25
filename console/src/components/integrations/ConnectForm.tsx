import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorText } from "@/components/add-project/status";
import { StepError } from "@/components/add-project/StepError";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { type Connection, type Integration, useConnect } from "@/data/integrations";
import { keys } from "@/data/keys";
import { OUTPUT_EVENTS, scopeName, splitScope } from "@/lib/connections";

/** The inner select's value for a whole outer scope: Radix select items can't have an empty value. */
const WHOLE = "whole";

/**
 * Picks what an integration sends to the repository: an account, a scope and, inside it, one of its
 * children. For an integration that can post events, also which ones, and whether it starts tasks. With
 * `change`, it replaces that connection. Taking an input's scope from another repository asks first. Add a project's step and the Integrations page share it.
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
	const [input, setInput] = useState(change?.input ?? i.can.start);
	const [events, setEvents] = useState<readonly string[]>(change?.outputEvents ?? []);
	const [error, setError] = useState<string | null>(null);
	const [move, setMove] = useState<string | null>(null);
	const names = i.scopeNames ?? { scope: "Scope", child: "Within it", whole: "All of it" };

	if (!account) return null;
	if (account.error) return <StepError error={account.error} onRetry={() => client.invalidateQueries({ queryKey: keys.integrations() })} />;
	const chosen = account.scopes.find((s) => s.id === scope);
	const picked = child || scope;
	const changed = !change || picked !== change.scope || input !== change.input || events.length !== change.outputEvents.length || events.some((e) => !change.outputEvents.includes(e));

	async function save(confirm: boolean) {
		if (!account) return;
		setError(null);
		try {
			const { linkedTo } = await connect.mutateAsync({ integration: i.name, account: account.account, scope: picked, ...(i.can.output && { input, outputEvents: [...events] }), replaces: change?.scope, confirm: confirm || undefined });
			if (linkedTo !== null) return setMove(linkedTo);
			setMove(null);
			setChosen({ scope: "", child: "" });
			setInput(i.can.start);
			setEvents([]);
			onSaved?.();
		} catch (e) {
			setMove(null);
			setError(errorText(e));
		}
	}

	return (
		<>
			{i.can.output && (
				<div className="w-full space-y-3">
					{i.can.start && (
						<Field orientation="horizontal" className="w-auto">
							<Switch id={`${id}-input`} checked={input} onCheckedChange={setInput} disabled={busy} />
							<FieldLabel htmlFor={`${id}-input`}>Requests there start tasks</FieldLabel>
						</Field>
					)}
					<FieldSet className="gap-2">
						<FieldLegend variant="label">Post there when</FieldLegend>
						<FieldGroup className="flex-row flex-wrap gap-x-5 gap-y-2">
							{OUTPUT_EVENTS.map((e) => (
								<Field key={e.id} orientation="horizontal" className="w-auto gap-2">
									<Checkbox
										id={`${id}-${e.id}`}
										checked={events.includes(e.id)}
										disabled={busy}
										onCheckedChange={(on) => setEvents((all) => (on === true ? [...all, e.id] : all.filter((x) => x !== e.id)))}
									/>
									<FieldLabel htmlFor={`${id}-${e.id}`} className="font-normal">
										{e.label}
									</FieldLabel>
								</Field>
							))}
						</FieldGroup>
					</FieldSet>
				</div>
			)}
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
				{account.scopes.some((s) => s.children.length > 0) && (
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
				)}
				<Button size="sm" disabled={!picked || !changed || (!input && !events.length) || busy} onClick={() => save(false)}>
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
							It is connected to <span className="font-mono">{move}</span>. {i.can.output ? "Its requests and events" : "New requests there"} will go to <span className="font-mono">{repo}</span> instead.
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
