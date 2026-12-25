Find where this change doesn't do what was asked.

Work out first what was asked for:

1. The approved spec, when there is one. Look for a spec file named in the request, in the reports of earlier stages, or among the pull request's files. It can be on another branch: `git show origin/<branch>:<path>` reads it. When the request is for one step of a spec, only that step counts.
2. Otherwise the issue: the Linear issue as it is now, and the request.

The requester's later replies win over both.

Then go through what was asked, point by point:

- Is each point done, and done as described? Quote the point a finding is about.
- Does it work for every case described, not only the main one?
- Does the change do something that wasn't asked for, and that the requester would want to know about?
- Does the pull request's description claim something the code doesn't do?

A choice the spec or the issue leaves open is not a finding.
