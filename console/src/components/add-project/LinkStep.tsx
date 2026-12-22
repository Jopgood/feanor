import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { failure } from "@/data/client";
import { linearTeamsQuery, type ProjectState, useSaveLink } from "@/data/projects";
import { Loading } from "./Loading";
import { errorText } from "./status";
import { StepError } from "./StepError";

/** The Project select's value for "The whole team": Radix select items can't have an empty value, and saving sends no project. */
const WHOLE_TEAM = "whole-team";

/** Step 2 (behavior 5): connect Linear, then link a team or one of its projects. Moving a link asks first. */
export function LinkStep({ repo, state }: { repo: string; state: ProjectState }) {
	const org = state.linear.org;
	const teams = useQuery({ ...linearTeamsQuery(), enabled: org !== null });
	const teamsError = failure(teams.error);
	// Saving invalidates the repository's state, so the new link shows (specs/data-access-layer.md, behavior 12).
	const saveLink = useSaveLink(repo);
	const busy = saveLink.isPending;
	const [team, setTeam] = useState("");
	const [project, setProject] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [move, setMove] = useState<string | null>(null);
	const id = useId();

	if (!org)
		return (
			<>
				<p className="text-sm text-muted-foreground">Connect your Linear workspace to pick a team or project for {repo}.</p>
				<Button asChild size="sm" className="w-fit">
					<a href="/console/auth/linear">Connect Linear</a>
				</Button>
			</>
		);
	if (teamsError) return <StepError error={teamsError.message} onRetry={() => teams.refetch()} />;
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
		setError(null);
		try {
			const r = await saveLink.mutateAsync({ team, project: project || undefined, confirm: confirm || undefined });
			if (r.linkedTo !== null) {
				setMove(r.linkedTo);
				return;
			}
			setMove(null);
			setTeam("");
			setProject("");
		} catch (e) {
			setError(errorText(e));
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
				<div className="grid gap-1 text-xs text-muted-foreground">
					<label htmlFor={`${id}-team`}>Team</label>
					<Select
						value={team}
						onValueChange={(v) => {
							setTeam(v);
							setProject("");
						}}
					>
						<SelectTrigger id={`${id}-team`} size="sm" className="min-w-48">
							<SelectValue placeholder="Choose a team" />
						</SelectTrigger>
						<SelectContent>
							{t.teams.map((x) => (
								<SelectItem key={x.id} value={x.id}>
									{x.name} ({x.key})
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className="grid gap-1 text-xs text-muted-foreground">
					<label htmlFor={`${id}-project`}>Project</label>
					<Select value={project || WHOLE_TEAM} onValueChange={(v) => setProject(v === WHOLE_TEAM ? "" : v)} disabled={!chosen}>
						<SelectTrigger id={`${id}-project`} size="sm" className="min-w-48">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={WHOLE_TEAM}>The whole team</SelectItem>
							{chosen?.projects.map((p) => (
								<SelectItem key={p.id} value={p.id}>
									{p.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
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
