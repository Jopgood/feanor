# Review guidance

What a review of this repository looks for, beyond what CI catches. The rules themselves are in [`AGENTS.md`](AGENTS.md).

## Always check

- **State in D1:** new state that changes on its own schedule goes in the relay's D1, not in the hidden state comment on the tracking issue ("Where things live").
- **Access on every data function:** a new function in `.factory/relay/src/data/` over a table with a `repo` column takes an `Access` first and filters or checks with it. `spans` and `findings` are reached only through their trace or review ("Relay data access").
- **No secrets in logs:** nothing logs, stores or posts a token, a webhook body, a prompt or issue text. Run output leaves the job only after `redact.ts`.
- **Outside data is parsed:** event files, API answers, files a worker wrote and stored rows go through a zod schema, and an error never quotes their content.
- **The factory never merges:** nothing weakens the hook, the merge check or the gates.

## Ignore

- Generated files: `worker-configuration.d.ts`, `console/dist/`.
- Lockfiles, apart from a dependency the pull request doesn't mention.
- Copied shadcn/ui components and data-table blocks, unless the change edits them.
