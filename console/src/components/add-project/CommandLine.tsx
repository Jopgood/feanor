import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

/** A one-line shell command with a copy button. */
export function CommandLine({ command }: { command: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<div className="flex items-center gap-2 rounded-md border bg-muted/40 py-1 pr-1 pl-3">
			<code className="min-w-0 flex-1 truncate font-mono text-xs">{command}</code>
			<Button
				variant="ghost"
				size="sm"
				aria-label="Copy the command"
				onClick={async () => {
					await navigator.clipboard?.writeText(command).catch(() => {});
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				}}
			>
				{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
			</Button>
		</div>
	);
}
