// GitHub data the runner reads: the Actions event file (`GITHUB_EVENT_PATH`),
// `gh api` responses and the Actions OIDC token response.
import * as z from "zod";

const Id = z.union([z.number(), z.string()]);
const User = z.looseObject({ login: z.string() });

/** Any event file. Each event the runner handles is parsed again with its own schema. */
export const GitHubEvent = z.looseObject({
	action: z.string().optional(),
	client_payload: z.unknown().optional(),
});
export type GitHubEvent = z.infer<typeof GitHubEvent>;

/** `issues` with action `labeled`. */
export const IssuesLabeledEvent = z.looseObject({
	label: z.looseObject({ name: z.string().optional() }).optional(),
	issue: z.looseObject({
		number: z.number(),
		user: User,
		html_url: z.string(),
		title: z.string(),
		body: z.string().nullish(),
	}),
});

/** `issue_comment` with action `created`. */
export const IssueCommentEvent = z.looseObject({
	comment: z.looseObject({
		user: User.extend({ type: z.string() }),
		author_association: z.string(),
		body: z.string(),
	}),
	issue: z.looseObject({ number: z.number(), html_url: z.string(), title: z.string() }),
});

/** `repository_dispatch` `linear-agent`, which a relay from before `factory-event` sends (legacy.ts). */
export const LinearAgentPayload = z.looseObject({
	issue: z.number(),
	/** `created` or `prompted`. */
	action: z.string().optional(),
	session: z.string().optional(),
	author: z.string(),
	reply: z.string().optional(),
	linear: z.looseObject({
		id: z.string(),
		identifier: z.string(),
		url: z.string(),
		title: z.string(),
		description: z.string(),
	}),
});

/** `repository_dispatch` `github-review`, sent by the relay's `/github` route. */
export const GitHubReviewPayload = z.looseObject({
	issue: Id.optional(),
	pr: Id.optional(),
	review: Id.optional(),
	reviewer: z.string().optional(),
	state: z.string().optional(),
	repo: z.string().optional(),
});

/** `repository_dispatch` `console-*`, which a relay from before `factory-event` sends (legacy.ts). */
export const ConsolePayload = z.looseObject({
	issue: Id.optional(),
	actor: z.string().optional(),
	text: z.string().optional(),
});
export type ConsolePayload = z.infer<typeof ConsolePayload>;

/** Any other `repository_dispatch`: an error monitor alert, forwarded whole. */
export const ErrorMonitorAlert = z.looseObject({
	type: z.string().optional(),
	issue: z.looseObject({ title: z.string().optional() }).optional(),
});

/** `gh api --paginate --slurp repos/…/issues/N/comments`: one array per page. */
export const IssueComment = z.looseObject({ id: z.number(), body: z.string().nullish() });
export const IssueCommentPages = z.array(z.array(IssueComment));

/** `gh api -X POST repos/…/issues/N/comments`. `{}` in a dry run. */
export const CreatedComment = z.looseObject({ id: z.number().optional() });

/** `gh api repos/…/pulls/N`. */
export const PullRequest = z.looseObject({
	html_url: z.string().optional(),
	state: z.string().optional(),
	draft: z.boolean().optional(),
	head: z.looseObject({ ref: z.string().optional() }).optional(),
});

/** `gh api repos/…/pulls/N` for a review stage: what it reviews. */
export const ReviewedPull = z.looseObject({
	number: z.number(),
	state: z.string(),
	draft: z.boolean().optional(),
	title: z.string(),
	body: z.string().nullish(),
	html_url: z.string(),
	base: z.looseObject({ ref: z.string().min(1), repo: z.looseObject({ default_branch: z.string().min(1) }) }),
});
export type ReviewedPull = z.infer<typeof ReviewedPull>;

/** A pull request's review: the answer to `POST repos/…/pulls/N/reviews`, and one row of the list. */
export const PostedReview = z.looseObject({ html_url: z.string(), body: z.string().nullish(), user: z.looseObject({ type: z.string().optional() }).nullish() });
/** `gh api --paginate --slurp repos/…/pulls/N/reviews`. */
export const PostedReviewPages = z.array(z.array(PostedReview));

/** `gh api repos/…/pulls/N/reviews/M`. */
export const Review = z.looseObject({ body: z.string().nullish() });

/** `gh api --paginate --slurp repos/…/pulls/N/reviews/M/comments`. */
export const ReviewCommentPages = z.array(
	z.array(
		z.looseObject({
			path: z.string(),
			line: z.number().nullish(),
			original_line: z.number().nullish(),
			user: z.looseObject({ login: z.string().optional() }).nullish(),
			diff_hunk: z.string().nullish(),
			body: z.string().nullish(),
		}),
	),
);

/** The `author_association`s of people whose words count. */
export const TRUSTED: ReadonlySet<string> = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const Author = z.looseObject({ login: z.string().min(1), type: z.string().optional() }).nullish();

/** `gh api repos/…/pulls/N/reviews/M`, to record it. */
export const WrittenReview = z.looseObject({
	id: z.number(),
	user: Author,
	author_association: z.string().optional(),
	body: z.string().nullish(),
	html_url: z.string(),
	submitted_at: z.string().nullish(),
});
export type WrittenReview = z.infer<typeof WrittenReview>;

/** One line comment of a pull request. A reply names the first comment of its thread. */
export const PullComment = z.looseObject({
	id: z.number(),
	pull_request_review_id: z.number().nullish(),
	in_reply_to_id: z.number().nullish(),
	user: Author,
	author_association: z.string().optional(),
	path: z.string(),
	line: z.number().nullish(),
	original_line: z.number().nullish(),
	body: z.string().nullish(),
	html_url: z.string(),
	created_at: z.string(),
});
export type PullComment = z.infer<typeof PullComment>;
/** `gh api --paginate --slurp repos/…/pulls/N/comments`. */
export const PullCommentPages = z.array(z.array(PullComment));

/** `gh api repos/…/pulls/N`: the branch it merges into. */
export const PullBase = z.looseObject({ base: z.looseObject({ ref: z.string().min(1) }) });

/** The Actions OIDC token endpoint (`ACTIONS_ID_TOKEN_REQUEST_URL`). */
export const OidcTokenResponse = z.looseObject({ value: z.string() });

/** `gh api repos/{owner}/{repo}`. */
export const Repository = z.looseObject({ default_branch: z.string().min(1) });

/** `gh api repos/{owner}/{repo}/branches/{branch}`. */
export const Branch = z.looseObject({ commit: z.looseObject({ sha: z.string().min(1) }) });

/** `gh api repos/…/pulls?state=closed&sort=updated`: one page, newest update first. */
export const ClosedPulls = z.array(z.looseObject({ number: z.number(), merged_at: z.string().nullish() }));

/** `gh api --paginate --slurp repos/…/pulls/N/files`: the pull request's changed files, page by page. */
export const PullFilesPages = z.array(
	z.array(z.looseObject({ filename: z.string().min(1), previous_filename: z.string().min(1).optional() })),
);

/** `gh api repos/…/pulls/N` for a merged pull request: who merged it, and the commit it made. */
export const MergedPull = z.looseObject({
	number: z.number(),
	html_url: z.string().optional(),
	merged_at: z.string().nullish(),
	merge_commit_sha: z.string().nullish(),
	merged_by: z.looseObject({ login: z.string(), type: z.string().optional() }).nullish(),
});
export type MergedPull = z.infer<typeof MergedPull>;

/** `gh api graphql` `{viewer{login}}`: the account `GH_TOKEN` acts as (the App's bot for an installation token). */
export const Viewer = z.looseObject({ data: z.looseObject({ viewer: z.looseObject({ login: z.string().min(1) }) }) });
