import { useState } from "react";
import { Button } from "@/components/ui/button";
import { type ContentPart, cutText } from "@/lib/trace-content";

/** A span's input or output: always text, never HTML, and the images `trace-content.ts` lets through. */
export function ContentParts({ title, parts }: { title: string; parts: ContentPart[] }) {
	return (
		<section aria-label={title} className="space-y-2">
			<h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h4>
			{parts.length === 0 && <p className="text-sm text-muted-foreground">Nothing recorded.</p>}
			{parts.map((p, i) => (
				// The parts of one span never change order.
				<div key={i}>
					{p.label && <p className="mb-1 font-mono text-[11px] text-muted-foreground">{p.label}</p>}
					{p.kind === "image" ? <img src={p.src} alt={`From the span's ${title.toLowerCase()}`} className="max-h-96 max-w-full rounded-md border" /> : <TextPart text={p.text} />}
				</div>
			))}
		</section>
	);
}

function TextPart({ text }: { text: string }) {
	const [all, setAll] = useState(false);
	const { shown, left } = cutText(text);
	return (
		<>
			<pre className="rounded-md border bg-muted/50 px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{all ? text : shown}</pre>
			{left > 0 && !all && (
				<div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground">
					<span>Cut at 100 KB: {left.toLocaleString()} more characters.</span>
					<Button size="xs" variant="outline" onClick={() => setAll(true)}>
						Show all
					</Button>
				</div>
			)}
		</>
	);
}
