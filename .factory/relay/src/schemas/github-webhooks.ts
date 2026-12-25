// GitHub App webhook bodies (`POST /github`), parsed after the signature check.
import * as z from "zod";

const Repo = z.looseObject({ full_name: z.string() });
const Repos = z.array(Repo).nullish();

/** Any App webhook: events without an installation are ignored. */
export const GitHubWebhook = z.looseObject({
	action: z.string().optional(),
	installation: z.looseObject({ id: z.number() }).nullish(),
	/** The repository an event is about, when it is about one: its activity row's `repo`. */
	repository: z.looseObject({ full_name: z.string() }).nullish(),
});
export type GitHubWebhook = z.infer<typeof GitHubWebhook>;

/** `installation` and `installation_repositories`. */
export const InstallationEvent = GitHubWebhook.extend({
	repositories: Repos,
	repositories_added: Repos,
	repositories_removed: Repos,
});
export type InstallationEvent = z.infer<typeof InstallationEvent>;

const RepoRef = z.looseObject({ repo: z.looseObject({ full_name: z.string().optional() }).nullish() }).nullish();

/** `pull_request_review`, as far as the ignore rule reads it (any action, from anyone). */
export const PullRequestReviewEvent = z.looseObject({
	action: z.string().optional(),
	review: z
		.looseObject({
			user: z.looseObject({ type: z.string().optional() }).nullish(),
			author_association: z.string().optional(),
		})
		.nullish(),
	pull_request: z
		.looseObject({
			state: z.string().optional(),
			head: RepoRef,
			base: RepoRef,
		})
		.nullish(),
});
export type PullRequestReviewEvent = z.infer<typeof PullRequestReviewEvent>;

/** A submitted review the ignore rule let through: what the dispatch needs. */
export const SubmittedReviewEvent = z.looseObject({
	review: z.looseObject({
		id: z.number(),
		user: z.looseObject({ login: z.string() }),
		state: z.string().optional(),
		body: z.string().nullish(),
	}),
	pull_request: z.looseObject({
		number: z.number(),
		html_url: z.string(),
		body: z.string().nullish(),
		user: z.looseObject({ type: z.string().optional() }).nullish(),
	}),
	repository: z.looseObject({ full_name: z.string() }),
});
export type SubmittedReviewEvent = z.infer<typeof SubmittedReviewEvent>;

const HookIssue = z.looseObject({
	number: z.number(),
	html_url: z.string(),
	title: z.string(),
	body: z.string().nullish(),
	user: z.looseObject({ login: z.string() }),
});

/** `issues`: only `labeled` is read further. */
export const IssuesEvent = z.looseObject({
	action: z.string().optional(),
	label: z.looseObject({ name: z.string().optional() }).nullish(),
	issue: HookIssue,
	repository: Repo,
});
export type IssuesEvent = z.infer<typeof IssuesEvent>;

/** `issue_comment`. */
export const IssueCommentEvent = z.looseObject({
	action: z.string().optional(),
	comment: z.looseObject({
		user: z.looseObject({ login: z.string(), type: z.string().optional() }),
		author_association: z.string(),
		body: z.string(),
	}),
	issue: HookIssue,
	repository: Repo,
});
export type IssueCommentEvent = z.infer<typeof IssueCommentEvent>;
