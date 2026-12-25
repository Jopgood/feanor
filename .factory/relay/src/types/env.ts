// The Worker's bindings (wrangler.jsonc): the D1 database, the R2 bucket, the console's assets,
// vars and secrets. Vars and secrets a deployment may leave unset are optional.

export interface Env {
	/** D1, with migrations/ applied. */
	DB: D1Database;
	/** R2, for traces' transcripts (src/traces.ts) and New task's images (src/uploads.ts); without it only spans are stored, and New task takes no images. */
	TRACES?: R2Bucket;
	/** The console's static build; absent without a build (and in tests). */
	ASSETS?: Fetcher;

	/** Where /error-monitor alerts are dispatched (a var). */
	GITHUB_REPO?: string;
	/** The repository whose `.github/workflows/factory.yml` may call /runner/* (a var); default Jopgood/feanor. */
	FEANOR_WORKFLOW_REPO?: string;

	TOKEN_ENCRYPTION_KEY?: string;

	LINEAR_CLIENT_ID?: string;
	LINEAR_CLIENT_SECRET?: string;
	LINEAR_AGENT_WEBHOOK_SECRET?: string;

	GITHUB_APP_ID?: string;
	GITHUB_APP_SLUG?: string;
	GITHUB_APP_PRIVATE_KEY?: string;
	GITHUB_APP_CLIENT_ID?: string;
	GITHUB_APP_CLIENT_SECRET?: string;
	GITHUB_WEBHOOK_SECRET?: string;

	TEMPLATE_REPO?: string;
	TEMPLATE_REF?: string;
	TEMPLATE_TOKEN?: string;

	/** Keep `debug` activity rows (a var), when set to something other than 0 or false. Off by default (src/log.ts). */
	LOG_DEBUG?: string;

	/** Days of activity rows the watchdog keeps (a var): default 30, and 0 keeps every row (src/watchdog.ts). */
	ACTIVITY_RETENTION_DAYS?: string;

	/** Days of run traces the watchdog keeps (a var), in D1 and R2: default 30, and 0 keeps every trace (src/traces.ts). */
	TRACE_RETENTION_DAYS?: string;

	/** Days the images of a task written in the console are kept (a var): default 90, and 0 keeps them (src/uploads.ts). */
	UPLOAD_RETENTION_DAYS?: string;

	/** Where each stored trace is also sent, as OTLP/HTTP JSON (a var): the receiver's full traces URL. Off when unset (src/trace-export.ts). */
	TRACE_EXPORT_URL?: string;
	/** The export's request headers (a secret), such as its credentials: `name=value,name=value`, values percent-encoded. */
	TRACE_EXPORT_HEADERS?: string;
	/** Send the redacted previews too (a var), when set to `true` or `1`. Off by default. */
	TRACE_EXPORT_PREVIEWS?: string;

	/** A Standard Webhooks `whsec_` secret; enables /error-monitor. */
	MONITOR_WEBHOOK_SECRET?: string;
}
