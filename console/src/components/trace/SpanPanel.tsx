import { useQuery } from "@tanstack/react-query";
import { CircleAlert, X } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { StatusBadge } from "@feanor/status-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { failure } from "@/data/client";
import { type Span, type Trace, transcriptQuery } from "@/data/traces";
import { type SpanContent, spanContent } from "@/lib/trace-content";
import { spanCost, spanTime, tokenCount } from "@/lib/trace-tree";
import { ContentParts } from "./ContentParts";
import { SPAN_TYPE } from "./span-type";

const preview = (text: string | null) => (text ? [{ kind: "text" as const, label: null, text }] : []);

/** The open span: its numbers, and its full input and output once the transcript is here. Previews stand in until then. */
export function SpanPanel({ repo, trace, span, parent, onClose }: { repo: string; trace: Trace; span: Span; parent: Span | null; onClose: () => void }) {
	const stored = trace.transcript_bytes !== null;
	const transcript = useQuery({ ...transcriptQuery(repo, trace.id), enabled: stored });
	const lines = transcript.data;
	const full = useMemo(() => (lines ? spanContent(lines, span, parent) : null), [lines, span, parent]);
	const error = failure(transcript.error);
	const type = SPAN_TYPE[span.type];
	const content: SpanContent = {
		input: full?.input.length ? full.input : preview(span.input_preview),
		output: full?.output.length ? full.output : preview(span.output_preview),
	};
	return (
		<section aria-label="Span" className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3">
				<div className="min-w-0">
					<p className="flex items-center gap-1.5 text-xs text-muted-foreground">
						<type.icon className="size-3.5" aria-hidden /> {type.label}
					</p>
					<h3 className="mt-0.5 flex flex-wrap items-center gap-2 font-medium break-words">
						{span.name}
						{span.error && (
							<StatusBadge tone="red">
								<CircleAlert /> Error
							</StatusBadge>
						)}
					</h3>
				</div>
				<Button variant="ghost" size="icon-sm" aria-label="Close the span" onClick={onClose}>
					<X className="size-4" />
				</Button>
			</div>
			<div className="min-h-0 flex-1 space-y-5 overflow-auto p-4">
				<dl className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-x-4 gap-y-3">
					<Fact label="Duration">{spanTime(span.duration_ms)}</Fact>
					<Fact label="Started after">{spanTime(span.started_at - trace.started_at)}</Fact>
					{span.model && <Fact label="Model">{span.model}</Fact>}
					{span.type !== "tool" && (
						<>
							<Fact label="Cost">{spanCost(span.cost_usd)}</Fact>
							<Fact label="Input">{tokenCount(span.input_tokens)}</Fact>
							<Fact label="Cache read">{tokenCount(span.cache_read_tokens)}</Fact>
							<Fact label="Cache write">{tokenCount(span.cache_write_tokens)}</Fact>
							<Fact label="Output">{tokenCount(span.output_tokens)}</Fact>
						</>
					)}
				</dl>
				{!stored && (
					<Note>
						Full content isn't stored for this trace: the relay has no R2 bucket, or the upload failed. These are previews, at most 200 characters each.
					</Note>
				)}
				{stored && transcript.isFetching && !lines && (
					<Note>
						<Spinner /> Loading the full content…
					</Note>
				)}
				{error && !transcript.isFetching && (
					<Note>
						<span className="flex-1">Couldn't load the full content, so these are previews: {error.message}</span>
						<Button size="xs" variant="outline" onClick={() => void transcript.refetch()}>
							Try again
						</Button>
					</Note>
				)}
				{/* Another span's "Show all" doesn't carry over. */}
				<ContentParts key={`in-${span.seq}`} title="Input" parts={content.input} />
				<ContentParts key={`out-${span.seq}`} title="Output" parts={content.output} />
			</div>
		</section>
	);
}

function Note({ children }: { children: ReactNode }) {
	return (
		<div role="status" className="flex items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
			{children}
		</div>
	);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="min-w-0">
			<dt className="text-[11px] text-muted-foreground">{label}</dt>
			<dd className="truncate font-mono text-xs">{children}</dd>
		</div>
	);
}
