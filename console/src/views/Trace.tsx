// One stage run's trace (specs/run-traces.md, behaviors 22 and 23): its totals, the waterfall of its
// spans, and the open span's input and output. The open span, search and "Errors only" are in the address.
import { useQuery } from "@tanstack/react-query";
import { FileQuestion, MousePointerClick, Search, SearchX } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useEffect, useMemo, useState } from "react";
import { Banner } from "@/components/app/Banner";
import { Loading } from "@/components/app/Loading";
import { SpanPanel } from "@/components/trace/SpanPanel";
import { TraceHeader } from "@/components/trace/TraceHeader";
import { Waterfall } from "@/components/trace/Waterfall";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { failure } from "@/data/client";
import type { Task } from "@/data/tasks";
import { type TraceView, traceQuery } from "@/data/traces";
import { traceSearch } from "@/lib/trace-search";
import { buildTree, collapsedAtFirst, isFiltering, matches, reveal, toggle, visibleRows } from "@/lib/trace-tree";

export function Trace({ repo, id, tasks }: { repo: string; id: string; tasks: readonly Task[] }) {
	const { data, error } = useQuery(traceQuery(repo, id));
	const failed = failure(error);
	if (data) return <TraceBody repo={repo} view={data} title={tasks.find((t) => t.issue === data.trace.issue)?.title ?? null} />;
	if (!failed) return <Loading />;
	if (failed.status !== 404) return <Banner failure={failed} />;
	return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<FileQuestion />
				</EmptyMedia>
				<EmptyTitle>Trace not found</EmptyTitle>
				<EmptyDescription>It isn't in {repo}, or it has expired: traces are deleted after the relay's retention period.</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}

function TraceBody({ repo, view, title }: { repo: string; view: TraceView; title: string | null }) {
	const { trace, spans } = view;
	const [{ span: selected, q, errors }, setSearch] = useQueryStates(traceSearch, { history: "replace" });
	const tree = useMemo(() => buildTree(spans), [spans]);
	const [collapsed, setCollapsed] = useState(() => {
		const first = collapsedAtFirst(tree);
		return selected === null ? first : reveal(tree, first, selected);
	});
	// A span found with a filter keeps its row when the filter goes.
	useEffect(() => {
		if (selected !== null) setCollapsed((c) => reveal(tree, c, selected));
	}, [tree, selected]);

	const filter = useMemo(() => ({ query: q, errorsOnly: errors }), [q, errors]);
	const filtering = isFiltering(filter);
	const rows = useMemo(() => visibleRows(tree, collapsed, filter), [tree, collapsed, filter]);
	const found = filtering ? rows.filter((r) => r.match).length : spans.length;
	const errorCount = useMemo(() => spans.filter((s) => matches(s, { query: "", errorsOnly: true })).length, [spans]);
	const parents = useMemo(() => collapsedAtFirst(tree), [tree]);
	const open = selected === null ? null : (tree.get(selected) ?? null);
	const parent = open?.parent == null ? null : (tree.get(open.parent)?.span ?? null);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<TraceHeader repo={repo} view={view} title={title} />
			<div className="flex min-h-0 flex-1 flex-col lg:flex-row">
				<div className="flex min-h-80 min-w-0 flex-1 flex-col lg:min-h-0">
					<div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2">
						<InputGroup className="h-8 w-full sm:w-52">
							<InputGroupAddon>
								<Search />
							</InputGroupAddon>
							<InputGroupInput value={q} onChange={(e) => void setSearch({ q: e.target.value || null })} placeholder="Search names and previews" aria-label="Search names and previews" />
						</InputGroup>
						<Label className="cursor-pointer gap-2 font-normal">
							<Checkbox checked={errors} onCheckedChange={(on) => void setSearch({ errors: on === true ? true : null })} />
							Errors only <span className="font-mono text-xs text-muted-foreground">{errorCount}</span>
						</Label>
						<span className="text-xs text-muted-foreground" role="status">
							{filtering ? `${found.toLocaleString()} of ${spans.length.toLocaleString()} spans` : `${spans.length.toLocaleString()} spans`}
							{trace.spans_dropped > 0 && `, ${trace.spans_dropped.toLocaleString()} more left out`}
						</span>
						{!filtering && parents.size > 0 && (
							<div className="ml-auto flex gap-1">
								<Button size="xs" variant="ghost" onClick={() => setCollapsed(new Set())}>
									Expand all
								</Button>
								<Button size="xs" variant="ghost" title="Collapse every subagent" onClick={() => setCollapsed(parents)}>
									Collapse all
								</Button>
							</div>
						)}
					</div>
					{rows.length === 0 ? (
						<Empty>
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<SearchX />
								</EmptyMedia>
								<EmptyTitle>No spans match</EmptyTitle>
								<EmptyDescription>{q ? "The search covers names and previews, not the full content." : "Nothing in this trace failed."}</EmptyDescription>
							</EmptyHeader>
							<Button size="sm" variant="outline" onClick={() => void setSearch({ q: null, errors: null })}>
								Clear filters
							</Button>
						</Empty>
					) : (
						<Waterfall
							trace={trace}
							rows={rows}
							collapsed={filtering ? null : collapsed}
							selected={selected}
							onSelect={(seq) => void setSearch({ span: seq })}
							onToggle={(seq) => setCollapsed((c) => toggle(c, seq))}
						/>
					)}
				</div>
				<aside className="flex min-h-80 min-w-0 flex-col border-t lg:min-h-0 lg:w-[42%] lg:border-t-0 lg:border-l">
					{open ? (
						<SpanPanel repo={repo} trace={trace} span={open.span} parent={parent} onClose={() => void setSearch({ span: null })} />
					) : (
						<Empty>
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<MousePointerClick />
								</EmptyMedia>
								<EmptyTitle>{selected === null ? "Select a span" : `No span ${selected}`}</EmptyTitle>
								<EmptyDescription>{selected === null ? "Its input and output show here." : "This trace doesn't have it. Select another one."}</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}
				</aside>
			</div>
		</div>
	);
}
