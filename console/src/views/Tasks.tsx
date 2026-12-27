import { ExternalLink, MoreHorizontal, Search, SearchX } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState } from "react";
import Markdown from "react-markdown";
import { EmptyState } from "@/components/blueprint/EmptyState";
import { StatusCountRow } from "@/components/charts/StatusCountRow";
import { Loading } from "@/components/app/Loading";
import { StatusBadge } from "@/components/status";
import { StatusBadge as ToneBadge } from "@feanor/status-badge";
import { Button } from "@/components/ui/button";
import { PullRequestPanel } from "@/components/PullRequestPanel";
import { DeliverySteps } from "@/components/DeliverySteps";
import { TaskReviews } from "@/components/reviews/TaskReviews";
import { StepsTable } from "@/components/StepsTable";
import { Card } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { type ApiFailure, failure } from "@/data/client";
import { type StageStatus, type Task, type TaskAction, useTaskAction } from "@/data/tasks";
import { statusCounts } from "@/lib/charts";
import { ago, speaker } from "@/lib/format";
import { openTask, repoParams } from "@/lib/routes";
import { cn } from "@/lib/utils";

// Loaded on its own, as the Activity view is (ActivityPage.tsx), so the task page doesn't grow by the table.
const TaskTimeline = lazy(() => import("@/components/activity/TaskTimeline").then((m) => ({ default: m.TaskTimeline })));

/** The open task's tab, from the address. */
export type TaskTab = "overview" | "activity";

const TABS = [
	{ id: "all", label: "All" },
	{ id: "waiting", label: "Waiting on you" },
	{ id: "running", label: "Running" },
	{ id: "failed", label: "Failed" },
	{ id: "done", label: "Done" },
] as const;

const BAR: Record<StageStatus, string> = {
	done: "bg-status-green",
	waiting: "bg-status-amber",
	running: "bg-status-blue",
	failed: "bg-status-red",
	pending: "bg-border",
};

export function Tasks({
	repo,
	tasks,
	query,
	selected,
	tab: taskTab,
	onSelect,
	onError,
}: {
	repo: string;
	tasks: Task[];
	query: string;
	selected: number | null;
	tab: TaskTab;
	onSelect: (issue: number) => void;
	onError: (e: ApiFailure | null) => void;
}) {
	const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("all");
	// Reply drafts live here, so a poll or a switch between tasks never loses one.
	const [drafts, setDrafts] = useState<Record<number, string>>({});

	const counts = useMemo(() => {
		return { all: tasks.length, ...statusCounts(tasks) };
	}, [tasks]);

	const q = query.trim().toLowerCase();
	const shown = tasks.filter(
		(t) =>
			(tab === "all" || t.status === tab) &&
			(!q || t.title.toLowerCase().includes(q) || String(t.issue).includes(q.replace("#", ""))),
	);
	const task = openTask(tasks, shown, selected);

	return (
		<div className="flex items-start gap-4 p-6">
			<div className="w-[360px] shrink-0">
				<div className="mb-3">
					<StatusCountRow counts={counts} active={tab} onSelect={setTab} />
				</div>
				<Tabs value={tab} onValueChange={(v) => setTab(v as (typeof TABS)[number]["id"])}>
					<TabsList className="mb-3 h-auto w-full justify-start gap-0.5 rounded-lg p-1">
						{TABS.map((t) => (
							<TabsTrigger
								key={t.id}
								value={t.id}
								className="h-auto flex-none cursor-pointer gap-0 px-2 py-1 text-xs data-active:shadow-sm"
							>
								{t.label} <span className="ml-1 font-mono opacity-70">{counts[t.id]}</span>
							</TabsTrigger>
						))}
					</TabsList>
				</Tabs>
				<Card className="overflow-hidden">
					{shown.length === 0 && <EmptyState className="m-3">No tasks here.</EmptyState>}
					{shown.map((t) => (
						<button
							key={t.issue}
							onClick={() => onSelect(t.issue)}
							className={cn(
								"block w-full cursor-pointer border-b px-4 py-3 text-left last:border-b-0 hover:bg-accent/60",
								task?.issue === t.issue && "bg-accent",
							)}
						>
							<div className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
								<span className="font-mono">#{t.issue}</span>
								<StatusBadge status={t.status} />
								<span className="ml-auto">{ago(t.updatedAt)}</span>
							</div>
							<div className="font-medium leading-snug">{t.title}</div>
							<div className="mt-1.5 text-xs text-muted-foreground">
								{t.origin.name} · {t.status === "done" ? "delivered" : `${t.stage} stage`}
							</div>
						</button>
					))}
				</Card>
			</div>

			<div className="min-w-0 flex-1">
				{task ? (
					<Detail
						key={task.issue}
						repo={repo}
						task={task}
						tab={taskTab}
						draft={drafts[task.issue] ?? ""}
						setDraft={(v) => setDrafts((d) => ({ ...d, [task.issue]: v }))}
						onError={onError}
					/>
				) : selected !== null ? (
					<TaskNotFound repo={repo} issue={selected} />
				) : (
					<EmptyState className="h-48">Select a task.</EmptyState>
				)}
			</div>
		</div>
	);
}

/** The address names a task the list doesn't have: an older one, or an issue that isn't a task. */
function TaskNotFound({ repo, issue }: { repo: string; issue: number }) {
	return (
		<Card>
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<SearchX />
					</EmptyMedia>
					<EmptyTitle>Task #{issue} not found</EmptyTitle>
					<EmptyDescription>
						The console lists tasks from the repository's 100 most recently updated issues. This one is older, or isn't a task. A task
						you just created can take a few seconds to show.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Button asChild variant="outline" size="sm">
						<a href={`https://github.com/${repo}/issues/${issue}`} target="_blank" rel="noreferrer">
							Open issue on GitHub <ExternalLink className="size-3.5" />
						</a>
					</Button>
				</EmptyContent>
			</Empty>
		</Card>
	);
}

function Detail({
	repo,
	task,
	tab,
	draft,
	setDraft,
	onError,
}: {
	repo: string;
	task: Task;
	tab: TaskTab;
	draft: string;
	setDraft: (v: string) => void;
	onError: (e: ApiFailure | null) => void;
}) {
	// The action invalidates the task, its pull request and the task lists, so they refresh (behavior 12).
	const action = useTaskAction(repo, task.issue);
	const busy = action.isPending;

	async function run(kind: TaskAction, text?: string) {
		onError(null);
		try {
			await action.mutateAsync({ action: kind, text });
			if (kind === "reply") setDraft("");
		} catch (e) {
			onError(failure(e));
		}
	}

	const runCount = new Set(task.runs.map((r) => r.url)).size;
	const outputs = Object.entries(task.outputs).filter(([, o]) => o && Object.keys(o).length > 0);

	const params = { ...repoParams(repo), issue: task.issue };

	return (
		<Card className="overflow-hidden">
			<div className="p-5 pb-4">
				<div className="flex items-start justify-between gap-4">
					<div className="min-w-0">
						<h2 className="text-lg font-semibold leading-snug">{task.title}</h2>
						<p className="mt-1 text-sm text-muted-foreground">
							<span className="font-mono">#{task.issue}</span> · <Origin task={task} />
							{task.requester && <> · requested by {task.requester}</>} · {runCount}{" "}
							{runCount === 1 ? "run" : "runs"}
						</p>
					</div>
					<div className="flex shrink-0 gap-2">
						{originLink(task) && (
							<Button asChild variant="blue" size="sm">
								<a href={task.origin.url ?? undefined} target="_blank" rel="noreferrer">
									Open in {task.origin.name}
								</a>
							</Button>
						)}
						<Button variant="outline" size="sm" disabled title="Not available yet" aria-label="More">
							<MoreHorizontal className="size-4" />
						</Button>
					</div>
				</div>
				<div className="mt-4 grid auto-cols-fr grid-flow-col gap-2">
					{task.progress.map((p) => (
						<div key={p.stage}>
							<div className={cn("h-1 rounded-full", BAR[p.status])} />
							<div className="mt-1.5 flex justify-between gap-2 text-xs">
								<span className="font-medium">{p.stage}</span>
								{p.status !== "pending" && <span className="text-muted-foreground">{p.status}</span>}
							</div>
						</div>
					))}
				</div>
			</div>

			{/* The tabs are links, so each has an address; Enter follows the focused one. */}
			<Tabs value={tab} activationMode="manual" className="gap-0">
				<TabsList variant="line" className="h-10 w-full justify-start px-4">
					<TabsTrigger value="overview" asChild className="flex-none">
						<Link to="/r/$owner/$name/tasks/$issue" params={params}>
							Overview
						</Link>
					</TabsTrigger>
					<TabsTrigger value="activity" asChild className="flex-none">
						<Link to="/r/$owner/$name/tasks/$issue/activity" params={params} search={{}}>
							Activity
						</Link>
					</TabsTrigger>
				</TabsList>
				<TabsContent value="activity" className="border-t">
					<Suspense fallback={<Loading />}>
						{/* A fixed height: the table scrolls inside it, under its toolbar. */}
						<div className="h-[calc(100svh-18rem)] min-h-[480px] *:h-full">
							<TaskTimeline repo={repo} issue={task.issue} running={task.status === "running"} />
						</div>
					</Suspense>
				</TabsContent>
				<TabsContent value="overview">
					<PullRequestPanel repo={repo} issue={task.issue} onError={onError} />
					<DeliverySteps repo={repo} issue={task.issue} onError={onError} />
					<TaskReviews repo={repo} issue={task.issue} />
					<StepsTable repo={repo} issue={task.issue} />

					<Separator />
					<div className="flex">
						<div className="min-w-0 flex-1 space-y-5 p-5">
							{task.request && <Message name={task.requester ?? "Requester"} text={task.request} />}
							{task.pending && task.status === "running" ? (
								<p className="flex items-center gap-2 text-muted-foreground">
									<Spinner /> Starting the first run…
								</p>
							) : (
								task.thread.length === 0 && !task.request && !task.pending && <p className="text-muted-foreground">No messages yet.</p>
							)}
							{task.thread.map((m, i) => {
								const who = speaker(m.from, m.text);
								return <Message key={i} name={who.name} text={who.text} factory={m.from.startsWith("factory/")} unposted={m.unposted} />;
							})}

							{task.status === "waiting" && (
								<Gate task={task} draft={draft} setDraft={setDraft} busy={busy} run={run} />
							)}
							{task.status === "failed" && <Failure task={task} busy={busy} run={run} />}
						</div>

						<aside className="w-[260px] shrink-0 space-y-5 border-l p-5">
							<h3 className="text-sm font-semibold">Outputs</h3>
							{outputs.length === 0 && <p className="text-sm text-muted-foreground">Nothing produced yet.</p>}
							{outputs.map(([stage, o]) => (
								<div key={stage} className="space-y-2">
									<div className="font-mono text-[11px] uppercase tracking-wide text-muted-foreground">{stage}</div>
									{Object.entries(o).map(([k, v]) => (
										<div key={k}>
											<div className="font-mono text-xs text-muted-foreground">{k}</div>
											<div className="line-clamp-4 text-sm break-words">
												<Value v={v} />
											</div>
										</div>
									))}
								</div>
							))}
							<div>
								<h3 className="mb-2 text-sm font-semibold">Runs</h3>
								{task.runs.length === 0 && <p className="text-sm text-muted-foreground">No runs yet.</p>}
								{task.runs.map((r, i) => (
									<a
										key={i}
										href={r.url}
										target="_blank"
										rel="noreferrer"
										className="flex items-center justify-between border-b py-2 text-sm last:border-b-0 hover:underline"
									>
										<span>{r.stage ?? "run"}</span>
										<ExternalLink className="size-3.5 text-muted-foreground" />
									</a>
								))}
							</div>
							<div className="space-y-1 text-xs text-muted-foreground">
								<a className="block hover:underline" href={task.url} target="_blank" rel="noreferrer">
									GitHub issue #{task.issue}
								</a>
								<div>Cost so far ${task.costUsd.toFixed(2)}</div>
							</div>
							{task.status === "running" && (
								<Button
									variant="danger"
									className="w-full"
									disabled={busy}
									onClick={() => window.confirm("Stop this task? The running workflow is cancelled.") && run("stop")}
								>
									Stop task
								</Button>
							)}
						</aside>
					</div>
				</TabsContent>
			</Tabs>
		</Card>
	);
}

/** One entry of the task's thread. */
function Message({ name, text, factory = false, unposted = false }: { name: string; text: string; factory?: boolean; unposted?: boolean }) {
	return (
		<div className="flex gap-3">
			<div
				className={cn(
					"flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium",
					factory ? "bg-primary text-primary-foreground" : "bg-accent text-muted-foreground",
				)}
			>
				{factory ? "F" : name[0]?.toUpperCase()}
			</div>
			<div className="min-w-0">
				<div className="text-xs font-semibold">
					{name}
					{unposted && <span className="ml-2 font-normal text-muted-foreground">not posted</span>}
				</div>
				<div className="md mt-1 text-[15px] leading-relaxed break-words">
					<Markdown>{text}</Markdown>
				</div>
			</div>
		</div>
	);
}

/** Where the task was asked: the integration, the item's name there when it isn't the tracking issue itself, and its link. */
function Origin({ task }: { task: Task }) {
	const { name, label, url } = task.origin;
	const item = label && !label.endsWith(`#${task.issue}`) ? `${name} ${label}` : name;
	if (!url) return <>{item}</>;
	return (
		<a className="text-link hover:underline" href={url} target="_blank" rel="noreferrer">
			{item}
		</a>
	);
}

/** Whether the origin has a page of its own, beside the tracking issue. */
const originLink = ({ origin, issue }: Task): boolean => origin.url !== null && !origin.label?.endsWith(`#${issue}`);

function Value({ v }: { v: unknown }) {
	const s = typeof v === "string" ? v : JSON.stringify(v);
	if (/^https?:\/\/\S+$/.test(s))
		return (
			<a className="text-link hover:underline" href={s} target="_blank" rel="noreferrer">
				{s.replace(/^https?:\/\/(github\.com\/)?/, "")}
			</a>
		);
	return <>{s}</>;
}

type Run = (action: TaskAction, text?: string) => Promise<void>;

function Gate({
	task,
	draft,
	setDraft,
	busy,
	run,
}: {
	task: Task;
	draft: string;
	setDraft: (v: string) => void;
	busy: boolean;
	run: Run;
}) {
	const approve = task.stage === "spec" ? "Approve spec" : "Approve";
	return (
		<div className="rounded-lg border bg-sidebar p-4">
			<div className="mb-3 flex items-center gap-2 text-sm font-medium">
				<span className="size-2 rounded-full bg-status-amber" />
				The <span className="font-mono">{task.stage}</span> stage is waiting on you
			</div>
			<Textarea
				value={draft}
				onChange={(e) => setDraft(e.target.value)}
				placeholder="Answer the question, or ask for changes"
				disabled={busy}
				aria-label="Reply"
			/>
			<div className="mt-3 flex justify-end gap-2">
				<Button variant="blue" disabled={busy} onClick={() => run("approve")}>
					{approve}
				</Button>
				<Button disabled={busy || !draft.trim()} onClick={() => run("reply", draft)}>
					Send reply
				</Button>
			</div>
		</div>
	);
}

function Failure({ task, busy, run }: { task: Task; busy: boolean; run: Run }) {
	return (
		<div className="rounded-lg border border-status-red-line bg-status-red-wash p-4">
			<div className="mb-2 flex items-center gap-2 text-sm font-medium text-status-red-foreground">
				<ToneBadge tone="red">Failed</ToneBadge>{" "}
				{task.pending ? (
					"The task didn't start"
				) : (
					<>
						The <span className="font-mono">{task.stage}</span> stage stopped
					</>
				)}
			</div>
			<p className="mb-3 text-sm break-words whitespace-pre-wrap">{task.error ?? "Unknown error."}</p>
			<Button disabled={busy} onClick={() => run("retry")}>
				{task.pending ? "Try again" : "Retry stage"}
			</Button>
		</div>
	);
}

export function Search_({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
	return (
		<div className={cn("relative min-w-0", className)}>
			<Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
			<Input
				className="pl-9"
				placeholder="Search tasks"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				aria-label="Search tasks"
			/>
		</div>
	);
}
