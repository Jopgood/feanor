import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, CircleAlert } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import type { Trace } from "@/data/traces";
import { axisTicks, bar, spanCost, spanTime, tokenCount, tokensIn, type TraceRow } from "@/lib/trace-tree";
import { cn } from "@/lib/utils";
import { SPAN_TYPE } from "./span-type";

const ROW = 30;
/** Name, bar, tokens, cost. The axis above the rows has the same columns. */
const COLUMNS = "grid grid-cols-[minmax(160px,1fr)_minmax(120px,1fr)_104px_60px] items-center gap-x-3 px-3";
const rowId = (seq: number) => `span-${seq}`;

/** One row per span, indented by depth, with its bar on the stage's time axis. The arrow keys move, open and close. */
export function Waterfall({
	trace,
	rows,
	collapsed,
	selected,
	onSelect,
	onToggle,
}: {
	trace: Trace;
	rows: TraceRow[];
	/** null while a filter shows its matches, whatever is collapsed. */
	collapsed: ReadonlySet<number> | null;
	selected: number | null;
	onSelect: (seq: number) => void;
	onToggle: (seq: number) => void;
}) {
	const scroller = useRef<HTMLDivElement>(null);
	const virtual = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scroller.current,
		estimateSize: () => ROW,
		overscan: 12,
		// React 19 warns when the virtualizer flushes inside a lifecycle (its docs, `useFlushSync`).
		useFlushSync: false,
	});
	const at = rows.findIndex((r) => r.node.span.seq === selected);

	// A linked span is brought into view, as is one the arrow keys reach.
	useEffect(() => {
		if (at >= 0) virtual.scrollToIndex(at, { align: "auto" });
		// Only when the selection moves: opening a row above it must not scroll back to it.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected]);

	const onKeyDown = (e: KeyboardEvent) => {
		const row = rows[at];
		const seq = row?.node.span.seq;
		const isClosed = seq !== undefined && Boolean(collapsed?.has(seq));
		const go = (i: number) => {
			const to = rows[Math.min(rows.length - 1, Math.max(0, i))];
			if (to) onSelect(to.node.span.seq);
		};
		if (e.key === "ArrowDown") go(at + 1);
		else if (e.key === "ArrowUp") go(at - 1);
		else if (e.key === "Home") go(0);
		else if (e.key === "End") go(rows.length - 1);
		else if (e.key === "ArrowRight" && row && seq !== undefined) {
			if (isClosed) onToggle(seq);
			else if (row.node.children.length) go(at + 1);
		} else if (e.key === "ArrowLeft" && row && seq !== undefined) {
			if (collapsed && row.node.children.length && !isClosed) onToggle(seq);
			else if (row.node.parent !== null) onSelect(row.node.parent);
		} else return;
		e.preventDefault();
	};

	const ticks = axisTicks(trace.duration_ms);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className={cn(COLUMNS, "h-7 shrink-0 border-b text-[11px] text-muted-foreground")} aria-hidden>
				<span>Span</span>
				<span className="relative h-full font-mono">
					{ticks.map((t) => (
						<span key={t.at} className="absolute inset-y-0 flex items-center border-l pl-1 whitespace-nowrap" style={{ left: `${t.left}%` }}>
							{spanTime(t.at).replace(/ 0[ms]$/, "")}
						</span>
					))}
				</span>
				<span className="text-right">Tokens in / out</span>
				<span className="text-right">Cost</span>
			</div>
			<div
				ref={scroller}
				role="tree"
				tabIndex={0}
				aria-label="Spans"
				aria-activedescendant={at >= 0 ? rowId(rows[at]?.node.span.seq ?? 0) : undefined}
				onKeyDown={onKeyDown}
				className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
			>
				<div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
					{virtual.getVirtualItems().map((item) => {
						const row = rows[item.index];
						if (!row) return null;
						const { seq } = row.node.span;
						return (
							<SpanRow
								key={seq}
								row={row}
								trace={trace}
								top={item.start}
								open={collapsed === null || !collapsed.has(seq)}
								selected={seq === selected}
								onSelect={() => onSelect(seq)}
								onToggle={collapsed === null ? null : () => onToggle(seq)}
							/>
						);
					})}
				</div>
			</div>
		</div>
	);
}

function SpanRow({
	row,
	trace,
	top,
	open,
	selected,
	onSelect,
	onToggle,
}: {
	row: TraceRow;
	trace: Trace;
	top: number;
	open: boolean;
	selected: boolean;
	onSelect: () => void;
	/** null when rows can't be closed. */
	onToggle: (() => void) | null;
}) {
	const { span, depth, children } = row.node;
	const type = SPAN_TYPE[span.type];
	const { left, width } = bar(span, trace);
	const time = spanTime(span.duration_ms);
	const parent = children.length > 0;
	return (
		// The tree takes the keys, and points here with aria-activedescendant.
		<div
			id={rowId(span.seq)}
			role="treeitem"
			aria-level={depth + 1}
			aria-selected={selected}
			aria-expanded={parent ? open : undefined}
			aria-label={`${type.label} ${span.name}, ${time}${span.error ? ", error" : ""}`}
			title={`${type.label}: ${span.name}\n${time}, ${spanTime(span.started_at - trace.started_at)} after the start${span.error ? "\nError" : ""}`}
			onClick={onSelect}
			className={cn(COLUMNS, "absolute inset-x-0 cursor-pointer text-sm hover:bg-accent", selected && "bg-accent shadow-[inset_2px_0_0_var(--foreground)]", !row.match && "opacity-50")}
			style={{ height: ROW, transform: `translateY(${top}px)` }}
		>
			<div className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: Math.min(depth, 12) * 14 }}>
				{parent && onToggle ? (
					<button
						type="button"
						tabIndex={-1}
						aria-label={`${open ? "Collapse" : "Expand"} ${span.name}`}
						className="-m-1 shrink-0 cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
						onClick={(e) => {
							e.stopPropagation();
							onToggle();
						}}
					>
						<ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
					</button>
				) : (
					<span className="w-3.5 shrink-0" />
				)}
				<type.icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
				<span className={cn("truncate", span.type === "subagent" && "font-medium")}>{span.name}</span>
				{span.error && <CircleAlert className="size-3.5 shrink-0 text-status-red" aria-hidden />}
			</div>
			<div className="relative h-full" aria-hidden>
				<div className={cn("absolute top-1/2 h-2 min-w-0.5 -translate-y-1/2 rounded-sm", span.error ? "bg-status-red" : type.bar)} style={{ left: `min(${left}%, calc(100% - 2px))`, width: `${width}%` }} />
			</div>
			{/* Only a request has tokens and a cost, so a tool call has neither. */}
			<span className="truncate text-right font-mono text-xs text-muted-foreground">{span.type !== "tool" && `${tokenCount(tokensIn(span))} / ${tokenCount(span.output_tokens)}`}</span>
			<span className="text-right font-mono text-xs">{span.type !== "tool" && spanCost(span.cost_usd)}</span>
		</div>
	);
}
