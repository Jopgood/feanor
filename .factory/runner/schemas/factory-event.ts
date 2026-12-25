// The one `repository_dispatch` the relay sends for every integration's input (specs/integrations.md):
// type `factory-event`, with this payload. The relay builds it (`dispatchFor` in its dispatch.ts) and
// the runner reads it (`resolveTask`), so the shape is defined once, here.
import * as z from "zod";

export const FACTORY_EVENT = "factory-event";

/** An integration's name, such as "linear". It goes in a command and a query string, so it is one plain word. */
export const IntegrationName = z.string().max(40).regex(/^[a-z][a-z0-9-]*$/, "expected an integration's name");

/** What the runner asks of a task's origin, through the relay. */
export const OriginCan = z.looseObject({
	/** The requester follows the task there, so messages are posted there. */
	converse: z.boolean().optional(),
	/** The request can be read again while the task runs. */
	reread: z.boolean().optional(),
	/** The task's delivery steps can be mirrored there. */
	steps: z.boolean().optional(),
});
export type OriginCan = z.infer<typeof OriginCan>;

export const FactoryEventPayload = z.looseObject({
	/**
	 * The tracking issue, where the caller workflow reads it for the run's name and its queue. A stop
	 * leaves it out (it is in `origin`), so a stop's own run never counts as one of the task's.
	 */
	issue: z.number().int().positive().optional(),
	/** The workflow picks its `stop` job by this. */
	kind: z.enum(["requested", "replied", "approved", "retry", "stop"]),
	origin: z.looseObject({
		integration: IntegrationName,
		/** Its name for people, such as "Linear". */
		displayName: z.string().min(1),
		can: OriginCan,
		issue: z.number().int().positive(),
		ref: z.string().nullable(),
		session: z.string().nullable(),
		thread: z.string().nullable(),
	}),
	/** Where it was typed, when that isn't the origin: an integration's name, such as "console". */
	via: z.string().nullish(),
	/** Who asked, by display name. */
	author: z.string(),
	/** What they wrote; empty when the item itself is the request. */
	text: z.string(),
	/** The files the text and the item link to, that only the integration can fetch. */
	attachments: z.array(z.string()),
	/** The item the request was made on, when the event carries it. */
	item: z
		.looseObject({ label: z.string(), url: z.string(), title: z.string(), description: z.string(), author: z.string().optional() })
		.nullable(),
});
export type FactoryEventPayload = z.infer<typeof FactoryEventPayload>;
