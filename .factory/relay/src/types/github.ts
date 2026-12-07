// Small GitHub helpers' shapes shared by the routes and their tests.

/** GET on the GitHub API with a token already bound: `get("repos/o/r/issues/1")`. */
export type GetFn = (path: string) => Promise<Response>;
