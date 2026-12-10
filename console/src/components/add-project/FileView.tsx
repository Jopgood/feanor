/** A file's contents behind a summary line, closed unless `open`. */
export function FileView({ title, note, content, open }: { title: string; note?: string; content: string | null; open?: boolean }) {
	return (
		<details open={open} className="min-w-0 rounded-md border">
			<summary className="cursor-pointer px-3 py-1.5 font-mono text-xs">
				{title} {note && <span className="text-muted-foreground">({note})</span>}
			</summary>
			<pre className="max-h-64 overflow-auto border-t bg-muted/40 px-3 py-2 font-mono text-[11px] leading-relaxed">{content ?? "(not readable)"}</pre>
		</details>
	);
}
