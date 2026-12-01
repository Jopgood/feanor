---
enabled: true
triggers:
  - provider: linear
    event: issue_labeled
    filter:
      teams: [JOP]
      projects: [Feanor]
      labels: [factory]
---
Use the Linear issue that triggered this run as the request:

- author: the requester
- URL: the Linear issue this work tracks; link the pull request on the GitHub tracking issue. A pull request that completes the issue puts the Linear identifier (for example JOP-26) in its title, which Linear treats as closing it; any other pull request for the issue (a spec, or one step of several) writes "Part of JOP-26" in its description instead, which links it without closing. The GitHub tracking issue closes with "Closes #N" from the pull request that completes it, or when the poll sees the Linear issue is done
- title / description: the description to follow
