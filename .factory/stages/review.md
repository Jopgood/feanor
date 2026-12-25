# Review

1. Start every finder at once, each as its own subagent of that name. Their definitions already say what to look for and where to write, so a short prompt is enough: "Review the pull request and write your report."
2. Wait until all of them have finished. Check that each report is there and is valid JSON. Start a finder again, once, when its report is missing or broken.
3. Merge the reports into the findings file.
4. When it holds no findings, stop here: no verifiers are needed.
5. Start every verifier at once, each as its own subagent of that name, with a prompt such as "Vote on every finding and write your votes." Don't say what you or a finder think of a finding.
6. Wait until all of them have finished. Check that each one voted on every finding. Start a verifier again, once, when its votes are missing or incomplete.

Never write a finder's report or a verifier's votes for it.
