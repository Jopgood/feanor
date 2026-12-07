// GitHub Actions workflow files, as `workflow.test.ts` reads them.
import * as z from "zod";

const Scalar = z.union([z.string(), z.number(), z.boolean()]);

export const Step = z.looseObject({
	name: z.string().optional(),
	uses: z.string().optional(),
	run: z.string().optional(),
	if: z.string().optional(),
	env: z.record(z.string(), z.string()).optional(),
	with: z.record(z.string(), Scalar).optional(),
});

export const Job = z.looseObject({
	if: z.string().optional(),
	uses: z.string().optional(),
	secrets: z.unknown().optional(),
	env: z.record(z.string(), z.string()).optional(),
	concurrency: z.looseObject({ group: z.string(), "cancel-in-progress": z.boolean() }).optional(),
	steps: z.array(Step).default([]),
});

export const Workflow = z.looseObject({
	"run-name": z.string().optional(),
	on: z.record(z.string(), z.looseObject({ types: z.unknown().optional() }).nullable()),
	permissions: z.unknown().optional(),
	concurrency: z.unknown().optional(),
	jobs: z.record(z.string(), Job),
});
export type Workflow = z.infer<typeof Workflow>;
