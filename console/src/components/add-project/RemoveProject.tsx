import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useRemoveLinks } from "@/data/projects";
import { errorText } from "./status";

/** Behavior 11: delete the repository's links in this Linear workspace, behind a confirmation. */
export function RemoveProject({ repo, links, onRemoved }: { repo: string; links: number; onRemoved: (r: { otherOrgLinks: number }) => void }) {
	const [open, setOpen] = useState(false);
	// Removing invalidates the repository's state and the lists (specs/data-access-layer.md, behavior 12).
	const removeLinks = useRemoveLinks(repo);
	const busy = removeLinks.isPending;
	const [error, setError] = useState<string | null>(null);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
				<Trash2 className="size-3.5" /> Remove project
			</Button>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Remove {repo}?</DialogTitle>
					<DialogDescription>
						This deletes its {links} {links === 1 ? "link" : "links"} to Linear in this workspace, so new issues stop going to it. It doesn't touch the repository: its{" "}
						<code>.factory/</code>, workflow and secret stay. Removing the App from the repository is done on GitHub.
					</DialogDescription>
				</DialogHeader>
				{error && <p className="text-sm text-status-red-foreground">{error}</p>}
				<DialogFooter>
					<DialogClose asChild>
						<Button variant="outline">Cancel</Button>
					</DialogClose>
					<Button
						variant="destructive"
						disabled={busy}
						onClick={async () => {
							setError(null);
							try {
								const r = await removeLinks.mutateAsync();
								setOpen(false);
								onRemoved(r);
							} catch (e) {
								setError(errorText(e));
							}
						}}
					>
						{busy && <Spinner />} Remove project
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
