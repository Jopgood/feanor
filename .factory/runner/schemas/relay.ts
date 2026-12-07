// Responses from Feanor's control plane (the relay Worker) at `/runner/*`.
import * as z from "zod";

/** `POST /runner/token`: a GitHub App installation token. */
export const AppTokenResponse = z.looseObject({ token: z.string().min(1) });

/** `POST /runner/sub-issues`: the Linear sub-issues the relay created, in step order. */
export const SubIssue = z.looseObject({
	step: z.number(),
	title: z.string(),
	identifier: z.string(),
	url: z.string().optional(),
});
export type SubIssue = z.infer<typeof SubIssue>;
export const SubIssuesResponse = z.array(SubIssue);
