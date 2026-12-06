---
displayName: Weekly dependency bump
enabled: false
triggers:
  - provider: schedule
    event: weekly
---
Every Monday, update the editor's dependencies and open a pull request if the tests pass.
