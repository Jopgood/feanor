// The incident eval's score (specs/review-measures.md, behaviors 25-29), all pure: whether the verdicts
// on a case hold together, what was caught, and the texts of the report and of a comparison.
import type { CaseResult, EvalReport, FindingVerdict, VerdictsFile } from "./schemas/eval.ts";
import type { Finding } from "./schemas/review.ts";
import type { CaseScore, EvalScore, SavedEval } from "./types/eval.ts";

/** A finding the review would send back to be fixed. */
export const isConfirmed = (f: Pick<Finding, "agreed" | "verdict">): boolean => f.agreed && f.verdict === "bug";

/** What is wrong with a case's verdicts, or null: every finding has one, and each names a known bug or says whether a confirmed one holds. */
export function verdictProblem({ known, findings }: Pick<CaseResult, "known" | "findings">, verdicts: readonly FindingVerdict[]): string | null {
	const ids = new Set(known.map((b) => b.id));
	const seqs = verdicts.map((v) => v.seq);
	if (new Set(seqs).size !== seqs.length) return "a finding has more than one verdict";
	if (seqs.some((s) => !findings.some((f) => f.seq === s))) return "a verdict is on no finding of the review";
	for (const f of findings) {
		const v = verdicts.find((x) => x.seq === f.seq);
		if (!v) return `finding ${f.seq} has no verdict`;
		if (v.known !== null && !ids.has(v.known)) return `the verdict on finding ${f.seq} names a bug the case doesn't have`;
		if (v.known === null && isConfirmed(f) && !v.verdict) return `finding ${f.seq} is a confirmed bug, so it needs a known bug, \`plausible\` or \`wrong\``;
	}
	return null;
}

/** A bug is caught only by a confirmed bug. Found but voted down, or confirmed as less, it is a near miss. */
export function scoreCase(result: CaseResult, verdicts: readonly FindingVerdict[]): CaseScore {
	const none: CaseScore = { result, caught: [], near: [], missed: [], bugs: 0, wrong: 0 };
	if (result.status !== "reviewed") return none;
	const seen = new Set(verdicts.flatMap((v) => v.known ?? []));
	const confirmed = result.findings.filter(isConfirmed);
	const of = (f: Finding) => verdicts.find((v) => v.seq === f.seq);
	const hit = new Set(confirmed.flatMap((f) => of(f)?.known ?? []));
	const ids = result.known.map((b) => b.id);
	return {
		result,
		caught: ids.filter((id) => hit.has(id)),
		near: ids.filter((id) => !hit.has(id) && seen.has(id)),
		missed: ids.filter((id) => !seen.has(id)),
		bugs: confirmed.length,
		wrong: confirmed.filter((f) => of(f)?.known === null && of(f)?.verdict === "wrong").length,
	};
}

const sum = (all: readonly number[]): number => all.reduce((a, b) => a + b, 0);

export function scoreEval(report: Pick<EvalReport, "cases">, verdicts: VerdictsFile): EvalScore {
	const cases = report.cases.map((c) => scoreCase(c, verdicts[c.id] ?? []));
	const done = cases.filter((c) => c.result.status === "reviewed");
	return {
		cases,
		known: sum(done.map((c) => c.result.known.length)),
		caught: sum(done.map((c) => c.caught.length)),
		near: sum(done.map((c) => c.near.length)),
		bugs: sum(done.map((c) => c.bugs)),
		wrong: sum(done.map((c) => c.wrong)),
		cost: sum(report.cases.map((c) => c.cost_usd + c.judge_cost_usd)),
		ms: sum(report.cases.map((c) => c.duration_ms)),
	};
}

// ---------- the texts ----------

/** Text from a run or a case, in one table cell or list item. */
const cell = (s: string): string => s.replace(/\s+/g, " ").replace(/[\\|]/g, "\\$&").replace(/</g, "&lt;").trim();
const usd = (n: number): string => `$${n.toFixed(2)}`;
const minutes = (ms: number): string => `${(ms / 60_000).toFixed(1)} min`;
const rate = (part: number, all: number): string => (all ? `${part} of ${all} (${Math.round((100 * part) / all)}%)` : "No data");
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string =>
	[head, head.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
const STATUS: Record<CaseResult["status"], string> = { reviewed: "reviewed", failed: "failed", not_run: "not run" };
const numberOf = (pull: string): string => `#${pull.split("/").at(-1)}`;

const settingsRows = (r: EvalReport): [string, string][] => [
	["Preset", r.preset],
	["Model", `${r.settings.model ?? "default"}${r.settings.effort ? `, ${r.settings.effort} effort` : ""}`],
	["Lenses", `${r.settings.lenses.join(", ")}${r.nits ? "" : ", without nits"}`],
	["Votes", `${r.settings.quorum} of ${r.settings.verifiers}`],
	["Limit per review", r.settings.budget_usd == null ? "none" : usd(r.settings.budget_usd)],
	["Changed setting", r.set === null ? "none" : `\`${cell(r.set)}\``],
	["Rules", r.rules === null ? "as at each case's base commit" : `from \`${cell(r.rules)}\`, not the case's own`],
	["Judge", r.judge_model],
	["Commit", `${r.commit}${r.changed ? ", with uncommitted changes in `.factory/`" : ""}`],
];

/** `report.md`. */
export function reportText({ report, verdicts }: SavedEval): string {
	const s = scoreEval(report, verdicts);
	const rows = s.cases.map(({ result: c, caught, near, missed, bugs, wrong }) => {
		const done = c.status === "reviewed";
		const names = (ids: string[]) => ids.map((id) => `\`${id}\``).join(", ") || "none";
		return [`[${numberOf(c.pull)}](${c.pull})`, STATUS[c.status], ...(done ? [names(caught), names(near), names(missed), `${wrong} of ${bugs}`] : ["", "", "", ""]), usd(c.cost_usd + c.judge_cost_usd), minutes(c.duration_ms)];
	});
	const left = s.cases.filter((c) => c.result.status !== "reviewed").map(({ result: c }) => `- ${numberOf(c.pull)} ${STATUS[c.status]}: ${cell(c.reason ?? "no reason was given")}`);
	const saw = report.cases.filter((c) => c.saw_checkout).map((c) => numberOf(c.pull));
	const details = s.cases.flatMap(({ result: c }) => {
		if (c.status !== "reviewed") return [];
		const lines = c.findings.flatMap((f) => {
			const v = (verdicts[c.id] ?? []).find((x) => x.seq === f.seq);
			if (!v || (!isConfirmed(f) && v.known === null)) return [];
			const what = isConfirmed(f) ? (v.known === null ? v.verdict : `caught \`${v.known}\``) : `near miss of \`${v.known}\` (${f.agreed ? `confirmed as ${f.verdict}` : `voted down, ${f.votes_real} of ${f.votes.length}`})`;
			return [`- ${f.seq}. **${what}**: ${cell(f.title)} (\`${cell(f.file)}${f.line === null ? "" : `:${f.line}`}\`). ${cell(v.reason)}`];
		});
		return [`### ${numberOf(c.pull)}\n\n${lines.join("\n") || "No confirmed bugs."}`];
	});
	return `${[
		"# Review eval",
		table(
			["Preset", "Known bugs caught", "Near misses", "Wrong findings", "Cost", "Review time"],
			[[report.preset, rate(s.caught, s.known), String(s.near), rate(s.wrong, s.bugs), `${usd(s.cost)} of ${usd(report.budget_usd)}`, minutes(s.ms)]],
		),
		table(["Case", "Status", "Caught", "Near misses", "Missed", "Wrong findings", "Cost", "Time"], rows),
		...(left.length ? [`Left out of the rates:\n\n${left.join("\n")}`] : []),
		...(saw.length ? [`**Check these by hand:** a run of ${saw.join(", ")} named the folder of this checkout, where the fixes are.`] : []),
		"## Settings",
		table(["Setting", "Value"], settingsRows(report)),
		"## Findings",
		...details,
	].join("\n\n")}\n`;
}

/** What changed from an earlier report, over the cases both of them finished. */
export function compareText(before: SavedEval, after: SavedEval): string {
	const finished = (e: SavedEval) => new Set(e.report.cases.filter((c) => c.status === "reviewed").map((c) => c.id));
	const [had, has] = [finished(before), finished(after)];
	const both = (e: SavedEval) => scoreEval({ cases: e.report.cases.filter((c) => had.has(c.id) && has.has(c.id)) }, e.verdicts);
	const [a, b] = [both(before), both(after)];
	const signed = (n: number, text: (n: number) => string = String) => (n === 0 ? "same" : `${n > 0 ? "+" : "-"}${text(Math.abs(n))}`);
	const points = () => (a.bugs && b.bugs ? signed(Math.round((100 * b.wrong) / b.bugs) - Math.round((100 * a.wrong) / a.bugs), (n) => `${n} points`) : "No data");
	const of = (e: EvalScore, id: string, bug: string): string => {
		const c = e.cases.find((x) => x.result.id === id);
		return c?.caught.includes(bug) ? "caught" : c?.near.includes(bug) ? "near miss" : c?.missed.includes(bug) ? "missed" : "not known then";
	};
	const bugs = b.cases.flatMap(({ result }) => result.known.map((k) => ({ pull: result.pull, bug: k.id, was: of(a, result.id, k.id), is: of(b, result.id, k.id) }))).filter((x) => x.was !== x.is);
	const old = new Map(settingsRows(before.report));
	const settings = settingsRows(after.report).flatMap(([name, value]) => (old.get(name) === value ? [] : [`- ${name}: ${old.get(name)} → ${value}`]));
	const only = [...new Set([...before.report.cases, ...after.report.cases].map((c) => c.id))].filter((id) => !had.has(id) || !has.has(id));
	return `${[
		"## Compared with the earlier run",
		`Before: ${cell(before.report.created_at)}. ${a.cases.length === 1 ? "1 case" : `${a.cases.length} cases`} finished in both${only.length ? `; left out here: ${only.map((id) => `\`${cell(id)}\``).join(", ")}` : ""}.`,
		table(
			["", "Before", "After", "Change"],
			[
				["Known bugs caught", rate(a.caught, a.known), rate(b.caught, b.known), signed(b.caught - a.caught)],
				["Near misses", String(a.near), String(b.near), signed(b.near - a.near)],
				["Wrong findings", rate(a.wrong, a.bugs), rate(b.wrong, b.bugs), points()],
				["Cost", usd(a.cost), usd(b.cost), signed(Number((b.cost - a.cost).toFixed(2)), usd)],
				["Review time", minutes(a.ms), minutes(b.ms), signed(b.ms - a.ms, minutes)],
			],
		),
		bugs.length ? `Known bugs that changed:\n\n${bugs.map((x) => `- ${numberOf(x.pull)} \`${x.bug}\`: ${x.was} → ${x.is}`).join("\n")}` : "No known bug changed.",
		settings.length ? `Settings that differ:\n\n${settings.join("\n")}` : "The settings are the same.",
	].join("\n\n")}\n`;
}
