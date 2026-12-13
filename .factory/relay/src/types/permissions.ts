// What the Feanor GitHub App needs from an installation (specs/add-a-project.md, behavior 4).
// Keys are GitHub's permission names in `GET /app/installations/:id`.

/** A permission and the least access that satisfies it. */
export interface Permission {
	key: string;
	label: string;
	access: "read" | "write";
}

export const REQUIRED_PERMISSIONS: Permission[] = [
	{ key: "contents", label: "Contents", access: "write" },
	{ key: "pull_requests", label: "Pull requests", access: "write" },
	{ key: "issues", label: "Issues", access: "write" },
	{ key: "workflows", label: "Workflows", access: "write" },
	{ key: "actions", label: "Actions", access: "write" },
	{ key: "metadata", label: "Metadata", access: "read" },
];

/** Without it, setting the Claude secret falls back to `gh secret set`. */
export const OPTIONAL_PERMISSIONS: Permission[] = [{ key: "secrets", label: "Secrets", access: "write" }];

/**
 * Webhook events the App must subscribe to. GitHub delivers Installation and Installation repositories
 * to every App without a subscription, and never lists them in an installation's `events`, so they
 * aren't here: requiring one reported a gap that no setting could close.
 */
export const REQUIRED_EVENTS: { key: string; label: string }[] = [{ key: "pull_request_review", label: "Pull request review" }];

/** What an installation lacks, as labels like "Issues (write)". */
export interface PermissionGaps {
	missing: string[];
	optional: string[];
	events: string[];
	secrets: { read: boolean; write: boolean };
	settingsUrl: string;
}
