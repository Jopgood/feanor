# Handoff

Deliver the result to the requester.

- **A pull request:** link it, and say what it does, how it was verified and what is left for them. Nothing is merged; merging is theirs.
- **An answer:** give it, with its evidence.

## After a breakdown

When the breakdown stage ran, the work continues as one sub-issue per delivery step.

- If `breakdown.sub_issues` lists issues, link each one, in order. Tell the requester the next steps:
  1. Merge the spec pull request.
  2. Add the `factory` label to the first step's issue to start it.
  3. After each step's pull request merges, label the next one.

  Each step runs as its own task, with its own pull request that closes only that step.
- If `breakdown.sub_issues` is missing or holds an `error`, the sub-issues weren't created. List the steps from `breakdown.steps` and ask the requester to file them as sub-issues of this issue, or to reply so the factory retries. Say what the error was.
