// The seam between Feanor's core and the places tasks come from and are answered in
// (specs/integrations.md). Core code reaches an integration only through the registry in
// src/integrations/index.ts, and never imports an integration's own modules
// (integrations.test.ts checks it).
import type { Access } from "./access.ts";
import type { ActivityIds, LogScope } from "./activity.ts";
import type { GitHubAuth } from "./config.ts";
import type { ConsoleSession } from "../schemas/cookies.ts";
import type { Env } from "./env.ts";

// ---------- where a task comes from ----------

/** An integration's account, such as a Linear workspace. */
export interface ConnectionKey {
	integration: string;
	account: string;
}

/** An account that has added Feanor (`connections`), without its tokens. */
export interface Connection extends ConnectionKey {
	id: string;
}

/** Something a connection can route to a repository, such as a Linear team, with what is inside it. */
export interface Scope {
	/** The integration's own key for it, as `routes.scope` stores it. */
	id: string;
	name: string;
	key?: string | undefined;
	/** Narrower scopes, whose routes win over this one's: a Linear team's projects. */
	children: Scope[];
}

/** What an integration calls its scopes, for people. */
export interface ScopeNames {
	/** A top scope, such as "Team". */
	scope: string;
	/** One inside it, such as "Project". */
	child: string;
	/** All of a top scope, such as "The whole team". */
	whole: string;
}

/** Where a task was asked from, and so where its questions and results go. */
export interface Origin {
	integration: string;
	repo: string;
	/** The task's tracking issue; null before it has one. */
	issue: number | null;
	/** The item's own ID in the integration, such as a Linear issue's UUID. */
	ref: string | null;
	/** The integration's conversation, such as a Linear agent session. */
	session: string | null;
	/** The thread replies go in, when it isn't the session. */
	thread: string | null;
	/** The integration's account it was asked from, such as a Linear workspace; null when it has none, or from before it was kept. */
	account?: string | null | undefined;
	/** The item's page in the integration, such as a Linear issue's; null when it has none, or from before it was kept. */
	url?: string | null | undefined;
}

/** The item a request was made on, as the integration shows it. */
export interface RequestItem {
	/** Its name for people, such as JOP-121. */
	label: string;
	url: string;
	title: string;
	description: string;
	/** Who created it, by display name. */
	author: string;
}

/** The one shape every integration's input becomes. `dispatchFor` (src/dispatch.ts) is its `factory-event` dispatch. */
export interface FactoryEvent {
	kind: "requested" | "replied" | "approved" | "retry" | "stop";
	origin: Origin;
	/** Where it was typed, when that isn't the origin: an integration's name, such as "console". */
	via: string | null;
	/** Who asked, by display name. */
	author: string;
	/** What they wrote; empty when the item itself is the request. */
	text: string;
	/** The files their text and the item's description link to, that only the integration can fetch. */
	attachments: string[];
	/** The item, when the event carries it. */
	item: RequestItem | null;
}

/**
 * Hands an event to the factory. It throws when no run was started or stopped, so the integration can
 * tell the person who asked. `auth` is an installation token the integration already holds for the
 * repository, so it isn't minted twice.
 */
export type Emit = (event: FactoryEvent, scope: LogScope, auth?: GitHubAuth) => Promise<void>;

// ---------- calls ----------

/** What a call on behalf of a request carries: whose rows it may see, and the IDs of its activity rows. */
export interface CallContext {
	env: Env;
	access: Access;
	scope: LogScope;
}

/** A webhook request, with its body already read. */
export interface WebhookCall {
	request: Request;
	env: Env;
	access: Access;
	body: string;
	/** Absent in tests that don't need `waitUntil`. */
	ctx: ExecutionContext | undefined;
}

/** A choice shown with a question; a picked one comes back as an ordinary reply. */
export interface Choice {
	label: string;
	value: string;
}

/** What Feanor tells the origin. */
export type OutboundMessage =
	| { kind: "question"; text: string; options?: Choice[] }
	| { kind: "progress" | "result" | "error"; text: string }
	/** What someone answered in the console, with their name, so the thread there stays complete. It asks for nothing. */
	| { kind: "answer"; text: string }
	/** A comment on the item itself, in one of its threads when `thread` is set, not in the conversation. */
	| { kind: "comment"; text: string; thread?: string | undefined };

/** The events a connection can be told about, in the order the console lists them. */
export const OUTPUT_EVENTS = ["question", "pull_request_ready", "task_done", "task_failed", "watchdog"] as const;
export type OutputKind = (typeof OUTPUT_EVENTS)[number];

/** What a connection with output events is told (src/outputs.ts): a short message, with links. */
export interface OutputEvent {
	kind: OutputKind;
	repo: string;
	issue: number;
	/** Feanor's own words, from a template: never the task's text. */
	text: string;
	/** The task in the console. */
	url: string;
	/** The task in its origin; null when there is nothing to name or link. */
	origin: RowLink | null;
	/** The pull request, for `pull_request_ready`. */
	pullRequest: string | null;
}

/** One delivery step of a spec, in order. */
export interface StepTask {
	title: string;
	description?: string | undefined;
	/** The spec's path, for the step's own run. */
	spec?: string | undefined;
	/** The step's own tracking issue. A runner from before `/runner/steps` asks for mirrors without one. */
	issue?: TrackingIssue | undefined;
	/** Its mirror's ID in the origin, when an earlier call made it: it isn't made again. */
	ref?: string | null | undefined;
}

/** A tracking issue on GitHub. */
export interface TrackingIssue {
	number: number;
	url: string;
	/** GitHub's own ID for it, when it was just created. */
	id?: number | undefined;
}

/** A step's mirror in the origin, such as a Linear sub-issue. */
export interface StepRef {
	/** 1 is the first. */
	step: number;
	title: string;
	/** Its own ID in the integration, as an origin's `ref`. */
	ref: string;
	/** Its name for people, such as JOP-131. */
	identifier: string;
	url?: string | undefined;
}

/** The request as it is now: the item's latest title, description, status and comments, oldest first. */
export interface CurrentRequest {
	id: string;
	identifier: string;
	title: string;
	description: string;
	url: string;
	status: string | null;
	comments: { author: string; createdAt: string; body: string }[];
	/** The files its description and comments link to, that only the integration can fetch. */
	attachments: string[];
}

// ---------- the activity log and the watchdog ----------

/** What the watchdog flags (specs/observability.md, behavior 4). */
export type FlagCause = "run_not_started" | "run_not_ended" | "request_unanswered";

/** The task a flag is about: the IDs of the row that raised it. */
export type IntegrationTask = Pick<ActivityIds, "integration" | "account" | "external_ref" | "external_session" | "repo" | "issue" | "run_id"> & {
	/** The item's address, when the caller has the request: people's own text, so only a link the integration recognises may be shown. */
	url?: string | null;
};

/** A watchdog flag, as an integration tells the person who asked. */
export interface Flag {
	cause: FlagCause;
	/** Feanor's own words for what went wrong and what to do next, from a template. */
	message: string;
	/** The run's conclusion from the Actions API, for `run_not_ended`. */
	conclusion?: string;
}

/** The label and link for a row's `external_ref`, so the console never builds an integration's URL. */
export interface RowLink {
	label: string;
	/** Null when the integration can't link the row from its IDs alone. */
	url: string | null;
}

// ---------- the contract ----------

/** What an integration offers. */
export interface Capabilities {
	/** People can ask for work there: through its webhook, or for the console, New task. */
	start: boolean;
	/** Questions and replies go back and forth there. */
	converse: boolean;
	/** It can be connected to hear about tasks (`announce`). */
	output: boolean;
	/** A task's delivery steps can be mirrored there (`mirrorSteps`). */
	steps: boolean;
	/** It holds files that need its token to fetch (`attachment`). */
	attachments: boolean;
	/** The request can be read again while a task runs (`reread`). */
	reread: boolean;
}

/** The two halves of an OAuth flow: the redirect out, and the answer coming back. */
export interface OAuthFlow {
	start(request: Request, env: Env): Promise<Response>;
	callback(request: Request, env: Env): Promise<Response>;
}

/**
 * A method that can refuse (`post`, `mirrorSteps`, `attachment`, `reread`) throws a `StatusError`
 * whose status and message the runner gets as they are.
 */
export interface Integration {
	/** The name rows carry in `integration`, such as "linear". */
	name: string;
	/** Its name for people, such as "Linear". */
	displayName: string;
	recommended?: boolean;
	can: Capabilities;
	/**
	 * Verifies a webhook and emits an event for each thing it asks of the factory. It answers at once
	 * and works in `ctx.waitUntil`, so the events aren't in the answer: they go to `emit`.
	 */
	webhook?(call: WebhookCall, emit: Emit): Promise<Response>;
	/** Adds Feanor to an account: `/install/<name>` and `/install/<name>/callback`. */
	connect?: OAuthFlow;
	/** A signed-in console user shows which account is theirs: `/console/auth/<name>` and its `/callback`. */
	identify?: {
		start(request: Request, env: Env, session: ConsoleSession): Promise<Response>;
		callback(request: Request, env: Env, session: ConsoleSession, ctx: ExecutionContext | undefined): Promise<Response>;
	};
	/** What a connection can route. An integration with it can be connected to a repository; the others are always on. */
	scopes?(env: Env, connection: Connection): Promise<Scope[]>;
	/** What it calls its scopes, for the console's form. */
	scopeNames?: ScopeNames;
	/** An account's name for people, such as a Linear workspace's. */
	accountName?(env: Env, connection: Connection): Promise<string>;
	/** Tells the origin something. */
	post(call: CallContext, origin: Origin, message: OutboundMessage): Promise<void>;
	/** Posts an event in `scope`, such as a channel, of a connection. It takes no replies. */
	announce?(env: Env, connection: Connection, scope: string, event: OutputEvent): Promise<void>;
	/**
	 * Mirrors a task's steps in the origin, in order, and returns the mirrors it made. `made` is
	 * told of each before the next, so a failure part way loses none.
	 */
	mirrorSteps?(call: CallContext, origin: Origin, steps: StepTask[], made?: (ref: StepRef) => Promise<void>): Promise<StepRef[]>;
	/** Fetches a file the origin holds, with the connection's token. */
	attachment?(call: CallContext, origin: Origin, url: string): Promise<Response>;
	/** Reads the request `origin.ref` names again. */
	reread?(call: CallContext, origin: Origin): Promise<CurrentRequest>;
	/** The label and link for a row of this integration's tasks, or null when it has nothing to show. */
	describe(row: IntegrationTask): RowLink | null;
	/** Tells the person who asked that something went wrong. Throws when it couldn't. */
	notify(env: Env, access: Access, task: IntegrationTask, flag: Flag): Promise<void>;
}
