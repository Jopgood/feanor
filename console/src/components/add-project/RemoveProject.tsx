import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useDisconnect } from "@/data/integrations";
import { errorText } from "./status";

/** Behavior 11: disconnect the repository from the user's integration accounts, behind a confirmation. */
export function RemoveProject({ repo, connections, onRemoved }: { repo: string; connections: number; onRemoved: (r: { others: number }) => void }) {
	const [open, setOpen] = useState(false);
	// Removing invalidates the repository's state and the lists (specs/data-access-layer.md, behavior 12).
	const disconnect = useDisconnect(repo);
	const busy = disconnect.isPending;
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
						This disconnects its {connections === 1 ? "integration" : `${connections} integrations`}, so requests there stop starting tasks in it. It doesn't touch the repository: its{" "}
						<code>.factory/</code>, workflow and secret stay, and it still takes tasks from the console and GitHub issues until the App is removed on GitHub.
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
								const r = await disconnect.mutateAsync(null);
								setOpen(false);
								onRemoved({ others: Object.values(r.others).reduce((sum, n) => sum + n, 0) });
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
