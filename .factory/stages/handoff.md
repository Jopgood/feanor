# Handoff

Deliver the result to the requester.

- **A pull request:** link it, and say what it does, how it was verified and what is left for them. Nothing is merged; merging is theirs.
- **Its review:** when `previous_stage_outputs.review` is there, give the number of open bugs (`open_bugs`), how many were found and fixed (`fixed`), and the link to the review (`url`). By `status`:
  - `clean`: say it has no open bugs.
  - `open_bugs`: the pull request is ready, but these bugs are still in it. Name each one in a line, with why it wasn't changed when it has a `reason`.
  - `incomplete`: say it was not fully reviewed, and give the `reason`.
  - `skipped`: say it was not reviewed, and give the `reason`.

  Without a `url`, the review isn't on GitHub, so list the open bugs here.
- **An answer:** give it, with its evidence.

## After a breakdown

When the breakdown stage ran, the work continues as one task per delivery step.

- If `breakdown.sub_issues` lists issues, link each one, in order. Tell the requester the next steps:
  1. Merge the spec pull request.
  2. Start the first step: with **Start step** on this task's page in the console (link `breakdown.steps_url`, when it is there), or on the step's own issue. For a step whose link is a GitHub issue that means adding the `factory` label, and elsewhere assigning or mentioning Feanor there.
  3. After each step's pull request merges, start the next one. The console offers it only then.

  Each step runs as its own task, with its own pull request that closes only that step.
- If `breakdown.mirror_error` is there, some steps have no sub-issue where the task was asked. Say so and give the error: the steps still exist and start from the console, or from their tracking issue on GitHub.
- If `breakdown.sub_issues` is missing or holds an `error`, the steps weren't created. List them from `breakdown.steps` and ask the requester to file them as sub-issues of this issue, or to reply so the factory retries. Say what the error was.
