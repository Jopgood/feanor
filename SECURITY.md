# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue.

Use GitHub's private vulnerability reporting: on this repository's **Security** tab, choose **Report a vulnerability**. Only the maintainer can see the report.

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get a reply within a few days.

## Scope

Of most interest:

- The factory workflow (`.github/workflows/factory.yml`) and runner (`.factory/runner/`): anything that lets someone without maintainer access trigger the factory, read its secrets, or push to the repository.
- The relay Worker (`.factory/relay/`): signature checks on `/linear-agent`, `/github` and `/error-monitor`, and the console API, which must only answer on localhost.

## Supported versions

Only the latest commit on `main` is supported.
