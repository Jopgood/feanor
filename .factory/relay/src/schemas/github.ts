// GitHub API and OAuth responses the relay reads. Only the fields the code reads.
import * as z from "zod";

const Login = z.looseObject({ login: z.string() });

// ---------- the App and its users ----------

/** `POST /app/installations/:id/access_tokens`. */
export const InstallationToken = z.looseObject({ token: z.string() });

/** `POST https://github.com/login/oauth/access_token`: no token when the code is rejected. */
/** The user token; `expires_in` (seconds) is set when the App has user-token expiry on, as GitHub defaults to (8 hours). */
export const OAuthToken = z.looseObject({ access_token: z.string().optional(), expires_in: z.number().optional() });
export type OAuthToken = z.infer<typeof OAuthToken>;

/** `GET /user`. */
export const User = z.looseObject({ login: z.string().optional(), id: z.number().optional() });

/** `GET /user/installations`. */
export const UserInstallations = z.looseObject({
	installations: z.array(z.looseObject({ id: z.number() })).optional(),
});

/** `GET /repos/:repo`, read with the user's token for their permissions. */
export const RepoPermissions = z.looseObject({
	permissions: z
		.looseObject({
			push: z.boolean().optional(),
			maintain: z.boolean().optional(),
			admin: z.boolean().optional(),
		})
		.optional(),
});

/** A GitHub error body: `{ message }`. */
export const ErrorBody = z.looseObject({ message: z.unknown().optional() });

// ---------- issues and pull requests ----------

/** `GET /repos/:repo/issues/:n`. */
export const Issue = z.looseObject({
	state: z.string().optional(),
	pull_request: z.unknown().optional(),
});
/** `GET /repos/:repo/issues?state=open`. */
export const Issues = z.array(Issue.extend({ number: z.number() }));

/** `POST /repos/:repo/issues`. */
export const CreatedIssue = z.looseObject({ number: z.number(), html_url: z.string() });

/** `GET /repos/:repo/issues/:n`, for its text. */
export const IssueText = z.looseObject({ title: z.string(), html_url: z.string(), body: z.string().nullish() });

/** The console's steps of a task: each tracking issue by its alias, null when it is gone. */
export const StepIssuesQuery = z.looseObject({
	errors: z.array(z.looseObject({ message: z.string().optional() })).optional(),
	data: z
		.looseObject({
			repository: z
				.record(
					z.string(),
					z
						.looseObject({
							state: z.string(),
							comments: z.looseObject({ nodes: z.array(z.looseObject({ databaseId: z.number(), body: z.string().nullish() })) }),
							closedByPullRequestsReferences: z
								.looseObject({
									nodes: z.array(z.looseObject({ number: z.number(), url: z.string(), merged: z.boolean(), repository: z.looseObject({ nameWithOwner: z.string() }) })),
								})
								.nullish(),
						})
						.nullable(),
				)
				.nullish(),
		})
		.nullish(),
});

/** A created issue, with the ID `POST /repos/:repo/issues/:n/sub_issues` takes. */
export const CreatedSubIssue = CreatedIssue.extend({ id: z.number() });

/** `GET /repos/:repo/issues/:n/comments`. */
export const IssueComments = z.array(z.looseObject({ id: z.number(), body: z.string().nullish() }));

/** `GET /repos/:repo/pulls/:n/reviews/:id/comments`: only the count is read. */
export const ReviewComments = z.array(z.unknown());

const RepoRef = z.looseObject({ repo: z.looseObject({ full_name: z.string() }).nullish() });

/** `GET /repos/:repo/pulls/:n`. */
export const PullRequest = z.looseObject({
	title: z.string(),
	html_url: z.string().optional(),
	state: z.string(),
	merged: z.boolean().nullish(),
	draft: z.boolean().nullish(),
	head: RepoRef.extend({ sha: z.string().optional(), ref: z.string().optional() }).optional(),
	base: RepoRef.optional(),
	changed_files: z.number().optional(),
	additions: z.number().optional(),
	deletions: z.number().optional(),
});

/** `GET /repos/:repo/pulls/:n`, for how it ended. `merge_commit_sha` is a test merge until `merged_at` is set. */
export const PullEnd = z.looseObject({ state: z.string(), merged_at: z.string().nullable(), merge_commit_sha: z.string().nullable() });

/** `GET /repos/:repo/commits`. */
export const Commits = z.array(
	z.looseObject({ sha: z.string(), commit: z.looseObject({ message: z.string(), committer: z.looseObject({ date: z.string().optional() }).nullable() }) }),
);

/** `GET /repos/:repo/pulls/:n/reviews`. */
export const Review = z.looseObject({
	id: z.number(),
	user: z.looseObject({ login: z.string(), type: z.string().optional() }).nullish(),
	author_association: z.string().optional(),
	state: z.string().optional(),
	body: z.string().nullish(),
	submitted_at: z.string().nullish(),
	html_url: z.string().optional(),
});
export type Review = z.infer<typeof Review>;
export const Reviews = z.array(Review);

/** `GET /repos/:repo/commits/:sha/check-runs`. */
export const CheckRuns = z.looseObject({
	check_runs: z
		.array(
			z.looseObject({
				name: z.string(),
				status: z.string().optional(),
				conclusion: z.string().nullish(),
				html_url: z.string().nullish(),
				details_url: z.string().nullish(),
			}),
		)
		.optional(),
});
export type CheckRun = NonNullable<z.infer<typeof CheckRuns>["check_runs"]>[number];

// ---------- Actions ----------

export const WorkflowRun = z.looseObject({
	id: z.number().optional(),
	name: z.string().nullish(),
	status: z.string().nullish(),
	conclusion: z.string().nullish(),
	html_url: z.string().optional(),
	event: z.string().optional(),
	run_started_at: z.string().nullish(),
	created_at: z.string().optional(),
	updated_at: z.string().optional(),
});
export type WorkflowRun = z.infer<typeof WorkflowRun>;

/** `GET /repos/:repo/actions/runs`. */
export const WorkflowRuns = z.looseObject({ workflow_runs: z.array(WorkflowRun).optional() });

// ---------- GraphQL ----------

const GraphQLErrors = z.array(z.looseObject({ message: z.string().optional() })).optional();

/** The console's task list: issues with their first comments. */
export const TasksQuery = z.looseObject({
	errors: GraphQLErrors,
	data: z
		.looseObject({
			repository: z
				.looseObject({
					issues: z
						.looseObject({
							nodes: z.array(
								z.looseObject({
									number: z.number(),
									title: z.string(),
									url: z.string(),
									updatedAt: z.string(),
									createdAt: z.string().optional(),
									state: z.string().optional(),
									comments: z.looseObject({
										nodes: z.array(z.looseObject({ databaseId: z.number(), body: z.string().nullish() })),
									}),
								}),
							),
						})
						.nullish(),
				})
				.nullish(),
		})
		.nullish(),
});
export type TaskIssue = NonNullable<NonNullable<NonNullable<z.infer<typeof TasksQuery>["data"]>["repository"]>["issues"]>["nodes"][number];

export const ThreadComment = z.looseObject({
	author: Login.nullish(),
	body: z.string().nullish(),
	path: z.string().nullish(),
	line: z.number().nullish(),
	originalLine: z.number().nullish(),
	url: z.string(),
	createdAt: z.string(),
	pullRequestReview: z.looseObject({ databaseId: z.number().nullish() }).nullish(),
});

/** A pull request's review threads. */
export const ThreadsQuery = z.looseObject({
	errors: GraphQLErrors,
	data: z
		.looseObject({
			repository: z
				.looseObject({
					pullRequest: z
						.looseObject({
							reviewThreads: z
								.looseObject({
									nodes: z.array(
										z.looseObject({
											isResolved: z.boolean(),
											comments: z.looseObject({ nodes: z.array(ThreadComment) }),
										}),
									),
								})
								.nullish(),
						})
						.nullish(),
				})
				.nullish(),
		})
		.nullish(),
});

// ---------- contents and git data ----------

/** `GET /repos/:repo/contents/:dir`. */
export const ContentsDir = z.array(z.looseObject({ type: z.string(), name: z.string() }));

/** `GET /repos/:repo`. */
export const Repository = z.looseObject({ default_branch: z.string() });
/** `GET /repos/:repo/git/ref/heads/:branch`. */
export const GitRef = z.looseObject({ object: z.looseObject({ sha: z.string() }) });
/** `GET /repos/:repo/git/commits/:sha`. */
export const GitCommit = z.looseObject({ tree: z.looseObject({ sha: z.string() }) });
/** `GET /repos/:repo/git/trees/:sha?recursive=1`. */
export const GitTree = z.looseObject({
	tree: z.array(z.looseObject({ path: z.string(), type: z.string().optional(), sha: z.string().optional() })),
});
/** `GET /repos/:repo/git/blobs/:sha`. */
export const GitBlob = z.looseObject({ content: z.string() });
/** `POST /repos/:repo/git/trees` and `/git/commits`. */
export const GitObject = z.looseObject({ sha: z.string() });
/** `POST /repos/:repo/pulls`. */
export const CreatedPullRequest = z.looseObject({ html_url: z.string() });
/** `POST /repos/:repo/git/refs`: the body isn't read. */
export const CreatedRef = z.looseObject({});

// ---------- Add a project (projects.ts, setup-pr.ts) ----------

/** `GET /app/installations/:id` (App JWT): what the installation granted. */
export const InstallationInfo = z.looseObject({
	id: z.number(),
	account: z.looseObject({ login: z.string(), type: z.string().optional() }).nullish(),
	html_url: z.string().optional(),
	permissions: z.record(z.string(), z.string()).optional(),
	events: z.array(z.string()).optional(),
});
export type InstallationInfo = z.infer<typeof InstallationInfo>;

/** `GET /user/installations` with the account, for the repository list. */
export const UserInstallationList = z.looseObject({
	installations: z.array(
		z.looseObject({
			id: z.number(),
			account: z.looseObject({ login: z.string(), type: z.string().optional() }).nullish(),
			html_url: z.string().optional(),
		}),
	),
});

/** `GET /user/installations/:id/repositories`, with the user's token. */
export const UserInstallationRepos = z.looseObject({
	repositories: z.array(
		z.looseObject({
			full_name: z.string(),
			permissions: z.looseObject({ admin: z.boolean().optional() }).optional(),
		}),
	),
});

/** `GET /repos/:repo` with an installation token: the default branch and the merge methods. */
export const RepoSettings = z.looseObject({
	default_branch: z.string(),
	allow_squash_merge: z.boolean().optional(),
	allow_merge_commit: z.boolean().optional(),
	allow_rebase_merge: z.boolean().optional(),
});

/** `GET /repos/:repo/pulls?state=open`. */
export const OpenPullRequests = z.array(
	z.looseObject({
		number: z.number(),
		title: z.string(),
		html_url: z.string(),
		created_at: z.string().optional(),
		head: z.looseObject({ ref: z.string() }),
	}),
);

/** `GET /repos/:repo/pulls/:n`, for merging. */
export const MergeablePullRequest = z.looseObject({
	number: z.number(),
	title: z.string(),
	html_url: z.string(),
	state: z.string(),
	merged: z.boolean().nullish(),
	draft: z.boolean().nullish(),
	mergeable_state: z.string().nullish(),
	head: z.looseObject({ ref: z.string(), sha: z.string().optional() }),
});
export type MergeablePullRequest = z.infer<typeof MergeablePullRequest>;

/** `GET /repos/:repo/pulls/:n/files`. */
export const PullRequestFiles = z.array(z.looseObject({ filename: z.string(), status: z.string().optional() }));

/** `GET /repos/:repo/rules/branches/:branch`: the rules that apply to the default branch. */
export const BranchRules = z.array(
	z.looseObject({
		type: z.string(),
		parameters: z
			.looseObject({
				required_approving_review_count: z.number().optional(),
				require_code_owner_review: z.boolean().optional(),
				required_status_checks: z.array(z.looseObject({ context: z.string() })).optional(),
			})
			.optional(),
	}),
);
export type BranchRules = z.infer<typeof BranchRules>;

/** `PUT /repos/:repo/pulls/:n/merge`. */
export const MergeResult = z.looseObject({ merged: z.boolean().optional(), sha: z.string().optional() });

/** `GET /repos/:repo/actions/secrets`: only the names are read. */
export const SecretsList = z.looseObject({ secrets: z.array(z.looseObject({ name: z.string() })) });

/** `GET /repos/:repo/actions/secrets/public-key`. */
export const SecretsPublicKey = z.looseObject({ key: z.string(), key_id: z.string() });

/** `POST /repos/:repo/pulls`: the number and the link. */
export const OpenedPullRequest = z.looseObject({ html_url: z.string(), number: z.number() });
