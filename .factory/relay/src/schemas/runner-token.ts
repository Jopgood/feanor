// The runner's GitHub Actions OIDC token (its header and claims) and GitHub's JWKS.
import * as z from "zod";

export const JwtHeader = z.looseObject({ alg: z.string(), kid: z.string().optional() });

/**
 * The claims the relay checks; the issuer and audience are compared, so any type passes here.
 * `job_workflow_ref` and `event_name` are optional so a token without them verifies and is then
 * refused with 403 by `callerRepo`, like any other workflow's.
 */
export const OidcClaims = z.looseObject({
	iss: z.unknown(),
	aud: z.unknown(),
	exp: z.number(),
	nbf: z.number().optional(),
	repository: z.string(),
	/** The workflow file the job runs: for a reusable workflow, the called one. */
	job_workflow_ref: z.string().optional(),
	event_name: z.string().optional(),
	/** The Actions run's ID; the runner's activity rows take it from here, not from their body. */
	run_id: z.union([z.string(), z.number()]).optional(),
});
export type OidcClaims = z.infer<typeof OidcClaims>;

/** One RSA key. The whole object goes to `importKey`, so unknown fields are kept. */
export const Jwk = z.looseObject({
	kid: z.string().optional(),
	kty: z.string(),
	n: z.string().optional(),
	e: z.string().optional(),
});
export type Jwk = z.infer<typeof Jwk>;

/** `GET https://token.actions.githubusercontent.com/.well-known/jwks`. */
export const Jwks = z.looseObject({ keys: z.array(Jwk).optional() });
