import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { failure } from "@/data/client";
import { type Finding, Outcome, useSetOutcome } from "@/data/reviews";
import { OUTCOME } from "@/lib/reviews";

/** The longest note the relay takes. */
const MAX_NOTE = 5000;

/** Changes a finding's outcome, with an optional note (behavior 6). */
export function ChangeOutcome({ repo, issue, finding }: { repo: string; issue: number; finding: Finding }) {
	const [open, setOpen] = useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" aria-label={`Change the outcome of ${finding.title}`}>
					Change outcome
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80">
				{/* Mounted when it opens, so it starts from the outcome the finding has now. */}
				<OutcomeForm repo={repo} issue={issue} finding={finding} onDone={() => setOpen(false)} />
			</PopoverContent>
		</Popover>
	);
}

function OutcomeForm({ repo, issue, finding, onDone }: { repo: string; issue: number; finding: Finding; onDone: () => void }) {
	const [outcome, setOutcome] = useState<Outcome | "">(finding.outcome?.outcome ?? "");
	const [note, setNote] = useState("");
	const save = useSetOutcome(repo, issue);
	const error = failure(save.error);
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				if (outcome) save.mutate({ finding, outcome, note }, { onSuccess: onDone });
			}}
		>
			<FieldGroup className="gap-4">
				<Field>
					<FieldLabel htmlFor="outcome">Outcome</FieldLabel>
					<Select value={outcome} onValueChange={(v) => setOutcome(Outcome.parse(v))} disabled={save.isPending}>
						<SelectTrigger id="outcome" className="w-full">
							<SelectValue placeholder="Pick an outcome" />
						</SelectTrigger>
						<SelectContent position="popper">
							<SelectGroup>
								{Outcome.options.map((o) => (
									<SelectItem key={o} value={o}>
										{OUTCOME[o].label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</Field>
				<Field>
					<FieldLabel htmlFor="outcome-note">Note (optional)</FieldLabel>
					<Textarea id="outcome-note" value={note} maxLength={MAX_NOTE} placeholder="Why?" disabled={save.isPending} onChange={(e) => setNote(e.target.value)} />
				</Field>
				{error && <FieldError>{error.message}</FieldError>}
				<Button type="submit" size="sm" className="self-end" disabled={!outcome || save.isPending}>
					{save.isPending && <Spinner />} Save outcome
				</Button>
			</FieldGroup>
		</form>
	);
}
