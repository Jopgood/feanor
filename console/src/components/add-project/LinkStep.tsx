import { Check } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { useLoad } from "@/hooks/use-load";
import { saveLink, type LinearTeams, type ProjectState } from "@/lib/api";
import { Loading } from "./Loading";
import { errorText } from "./status";
import { StepError } from "./StepError";

/** Step 2 (behavior 5): connect Linear, then link a team or one of its projects. Moving a link asks first. */
export function LinkStep({ repo, state, onSaved }: { repo: string; state: ProjectState; onSaved: () => Promise<void> }) {
	const org = state.linear.org;
	const teams = useLoad<LinearTeams>(org ? "/api/linear/teams" : null);
	const [team, setTeam] = useState("");
	const [project, setProject] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [move, setMove] = useState<string | null>(null);

	if (!org)
		return (
			<>
				<p className="text-sm text-muted-foreground">Connect your Linear workspace to pick a team or project for {repo}.</p>
				<Button asChild size="sm" className="w-fit">
					<a href="/console/auth/linear">Connect Linear</a>
				</Button>
			</>
		);
	if (teams.error) return <StepError error={teams.error.message} onRetry={teams.reload} />;
	const t = teams.data;
	if (!t) return <Loading />;
	if (!t.installed)
		return (
			<>
				<p className="text-sm text-muted-foreground">Feanor isn't added to this Linear workspace yet.</p>
				<Button asChild size="sm" className="w-fit">
					<a href="/install/linear">Add to Linear</a>
				</Button>
			</>
		);

	const name = (l: { team: string; project: string }) => {
		const tm = t.teams.find((x) => x.id === l.team);
		const pj = tm?.projects.find((p) => p.id === l.project);
		return pj ? `${tm?.name} / ${pj.name}` : (tm?.name ?? l.team);
	};
	const chosen = t.teams.find((x) => x.id === team);

	async function save(confirm: boolean) {
		setBusy(true);
		setError(null);
		try {
			const r = await saveLink(repo, { team, project: project || undefined, confirm: confirm || undefined });
			if ("linkedTo" in r) {
				setMove(r.linkedTo);
				return;
			}
			setMove(null);
			setTeam("");
			setProject("");
			await onSaved();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			{state.links.length > 0 ? (
				<ul className="space-y-1 text-sm">
					{state.links.map((l) => (
						<li key={`${l.team}/${l.project}`} className="flex items-center gap-2">
							<Check className="size-3.5 text-status-green-foreground" /> Linked to <span className="font-medium">{name(l)}</span>
						</li>
					))}
				</ul>
			) : (
				<p className="text-sm text-muted-foreground">Pick the Linear team, or one of its projects, whose issues go to {repo}.</p>
			)}
			<div className="flex flex-wrap items-end gap-2">
				<label className="grid gap-1 text-xs text-muted-foreground">
					Team
					<NativeSelect size="sm" className="min-w-48" value={team} onChange={(e) => { setTeam(e.target.value); setProject(""); }}>
						<NativeSelectOption value="">Choose a team</NativeSelectOption>
						{t.teams.map((x) => (
							<NativeSelectOption key={x.id} value={x.id}>
								{x.name} ({x.key})
							</NativeSelectOption>
						))}
					</NativeSelect>
				</label>
				<label className="grid gap-1 text-xs text-muted-foreground">
					Project
					<NativeSelect size="sm" className="min-w-48" value={project} onChange={(e) => setProject(e.target.value)} disabled={!chosen}>
						<NativeSelectOption value="">The whole team</NativeSelectOption>
						{chosen?.projects.map((p) => (
							<NativeSelectOption key={p.id} value={p.id}>
								{p.name}
							</NativeSelectOption>
						))}
					</NativeSelect>
				</label>
				<Button size="sm" disabled={!team || busy} onClick={() => save(false)}>
					{busy && <Spinner />} {state.links.length ? "Add link" : "Save link"}
				</Button>
			</div>
			{error && <p className="text-sm text-status-red-foreground">{error}</p>}
			<Dialog open={move !== null} onOpenChange={(o) => !o && setMove(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Move the link?</DialogTitle>
						<DialogDescription>
							{chosen?.projects.find((p) => p.id === project)?.name ?? chosen?.name} is linked to <span className="font-mono">{move}</span>. Move the link from{" "}
							<span className="font-mono">{move}</span> to <span className="font-mono">{repo}</span>? Its new issues will go to {repo} instead.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button disabled={busy} onClick={() => save(true)}>
							{busy && <Spinner />} Move the link
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
