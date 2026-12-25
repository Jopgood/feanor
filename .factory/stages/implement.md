# Implement

Implement the change as described, then verify it.

When there is an approved spec with one delivery step, implement it on the spec's branch and pull request; its validation section is your checklist. Link the pull request on the issue, and put the issue identifier in the pull request title, since this pull request completes it.

When the issue is one step of an approved spec (its description names the spec and the step), implement only that step, on a new branch from the default branch, in its own pull request. The step's description and the spec's validation for it are your checklist. Put this step's issue identifier in the title, and write "Part of <parent identifier>" in the description, so merging closes the step and not its parent.

Every pull request this stage finishes closes this task's GitHub tracking issue: write "Closes #<tracking issue number>" in its description, including on a spec's pull request you build on. A step has its own task and tracking issue, so this closes only the step's.

When the input is a pull request review (the request or the latest requester entry starts with `@reviewer (review on <pull request link>, <state>)`), address each comment on the same branch and pull request: check out its head branch, push there, and don't open a new pull request. In the handoff, list for every line comment and the review summary what changed, or why nothing did. Don't comment on GitHub.

Verify in two parts:

1. Static checks: follow the repo's agent guidance (AGENTS.md) for which checks to run.
2. For any change a user can see, run the app and prove it works, following the repo's own guidance or skills for running it. The pull request is not done until its description has a Visual proof section with screenshots, or an exact account of why the app couldn't be run.

Before opening a PR, use skills/merge-risk/SKILL.md to mitigate risk ahead of PR, if possible.

Report the "Impact" and "Rollback cost" as sectioned headings in the PR, with a **Verdict** matching the risk for that category, and a brief summary for each.

After pushing, wait for the pull request's checks with `gh pr checks <pr> --watch`. If none appear, start the repo's CI workflow with `gh workflow run <workflow> --ref <branch>` and watch again. Fix any failure and push until they pass, or say in the pull request why one can't pass.

When the checks pass and the work is complete, mark the pull request ready for review with `gh pr ready <pr>`, unless a review follows this stage: the runner then marks it ready when the review ends. Leave it as a draft when anything is unfinished or a check can't pass, and say why in the handoff.
