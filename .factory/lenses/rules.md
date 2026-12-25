Find where this change breaks the repository's own rules: the copies of `AGENTS.md` and `REVIEW.md` from the default branch, in the input folder.

- `REVIEW.md` says what matters in a review of this repository, and what to ignore. It wins over the lenses' own instructions about what to report.
- `AGENTS.md` says how its code is written. Report a rule only when the change breaks it, and quote the rule.
- Leave out what a check already catches, such as formatting, types and lint, unless the change turns the check off.

When the default branch has neither file, report no findings. A broken rule is a `nit` unless breaking it makes something fail in production.
