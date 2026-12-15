// D1 rows, for the columns each query selects (migrations/).
import * as z from "zod";
import { StepRecord } from "../../../runner/schemas/step.ts";

export const WorkspaceRow = z.looseObject({
	app_token_enc: z.string(),
	refresh_token_enc: z.string().nullish(),
	app_user_id: z.string().nullish(),
	expires_at: z.number().nullish(),
});
export type WorkspaceRow = z.infer<typeof WorkspaceRow>;

/** `SELECT github_installation_id AS id`. */
export const InstallationIdRow = z.looseObject({ id: z.number() });

export const RepoRow = z.looseObject({ repo: z.string() });

export const OrgRow = z.looseObject({ linear_org_id: z.string() });

/** A task's repository and tracking issue. */
export const SessionRow = z.looseObject({ repo: z.string(), tracking_issue: z.number().nullable() });
export type SessionRow = z.infer<typeof SessionRow>;

/** The Linear issue and agent session for a tracking issue. */
export const AgentSessionRow = z.looseObject({
	linear_issue_id: z.string(),
	agent_session_id: z.string().nullish(),
});
export type AgentSessionRow = z.infer<typeof AgentSessionRow>;

export const LinkRow = z.looseObject({
	linear_org_id: z.string(),
	linear_team_id: z.string(),
	linear_project_id: z.string(),
	repo: z.string(),
});
export type LinkRow = z.infer<typeof LinkRow>;

/** `SELECT 1 …`: only whether a row came back. */
export const AnyRow = z.looseObject({});

/** `SELECT count(*) AS n`. */
export const CountRow = z.looseObject({ n: z.number() });

/** A `steps` row, without `id` and `repo`: the step record the runner posted. */
export const StepRow = StepRecord;

/** `SELECT budget_usd FROM budgets`. */
export const BudgetRow = z.looseObject({ budget_usd: z.number() });
