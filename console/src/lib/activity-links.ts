// What a row of the Activity view names and links to: its Task cell, and the links in its sheet.
// The relay builds the integration links (`row.links`); the console only adds "Open task", its own page.
import type { ActivityLinks } from "./activity-schema";

/**
 * The fields of a row read here. Nullable, unlike the inferred `ActivityRow`: a row that isn't tied
 * to a task has no repository, issue or run.
 */
export interface LinkRow {
	repo?: string | null;
	issue?: number | null;
	external_ref?: string | null;
	run_id?: string | null;
	integration?: string | null;
	links?: ActivityLinks;
}

/** The repository's short name, `owner/name` → `name`. */
const short = (repo: string) => repo.split("/")[1] ?? repo;

/** The Task cell: `repo#issue` (`#issue` in one repository's view), and the integration's ID when it differs. */
export function taskLabel(row: LinkRow, scoped: boolean): { issue: string | null; ref: string | null } {
	const ref = row.links?.task?.label ?? row.external_ref ?? null;
	const issue = row.repo && row.issue ? (scoped ? `#${row.issue}` : `${short(row.repo)}#${row.issue}`) : null;
	return { issue, ref: ref && ref !== `${row.repo}#${row.issue}` ? ref : null };
}

/** The API's spelling of a row's repository: rows store it lowercased. */
export function apiRepo(rowRepo: string | null | undefined, repos: readonly string[]): string | null {
	if (!rowRepo) return null;
	return repos.find((r) => r.toLowerCase() === rowRepo.toLowerCase()) ?? null;
}

/** An integration's name for a label: `linear` → "Linear". */
export const integrationName = (name: string | null | undefined) => (name ? name[0]?.toUpperCase() + name.slice(1) : "its integration");

export interface RowLink {
	label: string;
	value: string;
	/** A page outside the console, opened in a new tab. */
	href: string | null;
}

/** The task a row's "Open task" opens, or null when the row has no issue or a repository the session doesn't see. */
export function rowTask(row: LinkRow, repos: readonly string[]): { repo: string; issue: number } | null {
	const repo = apiRepo(row.repo, repos);
	return repo && row.issue ? { repo, issue: row.issue } : null;
}

/** The trace page a finished stage's row opens, or null when it has no trace or its repository isn't one the session sees. */
export function rowTrace(row: LinkRow, repos: readonly string[]): { repo: string; trace: string } | null {
	const repo = apiRepo(row.repo, repos);
	const trace = row.links?.trace;
	return repo && trace ? { repo, trace } : null;
}

/** The pull request for the row's task, when there is one. */
export interface RowPullRequest {
	number: number;
	title: string;
	url: string;
}

/** The Actions run, the tracking issue, the pull request, and the task in its integration. */
export function rowLinks(
	row: LinkRow,
	repo: string | null,
	pr: RowPullRequest | null,
): RowLink[] {
	const issue = row.issue ?? null;
	const links = row.links;
	const task = links?.task;
	const items: RowLink[] = [];
	if (links?.run) items.push({ label: "Actions run", value: row.run_id ?? "", href: links.run });
	if (links?.issue && repo && issue) items.push({ label: "Tracking issue", value: `${repo}#${issue}`, href: links.issue });
	if (pr) items.push({ label: "Pull request", value: `#${pr.number} ${pr.title}`, href: pr.url });
	// GitHub's own task is its tracking issue, listed above.
	if (task && task.url !== links?.issue) items.push({ label: `Task in ${integrationName(row.integration)}`, value: task.label, href: task.url });
	return items;
}
