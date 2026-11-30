# Linear `feanor` app user (JOP-37)

## Summary
In Linear, typing `@` opens a picker that cannot resolve `@factory`, so users must dismiss it to finish a message. Register Feanor as a Linear app (agent) user named `feanor`, the project's real name. Then `@feanor` is a real, pickable mention, and the factory reacts to it. The trigger logic stays behind one function, so Slack and other tools can reuse it later. Plain-text `@factory` keeps working, and so does plain-text `@feanor`. The names live in one place, so a rename is a one-line change.

## Behavior
1. Typing `@fac` in a Linear comment shows `feanor` in the picker. Picking it inserts a mention and the user can keep typing.
2. A comment on an in-progress factory issue that mentions the `feanor` user (picked mention) is forwarded to the factory the same way a plain `@factory` comment is today: `linear-comment` dispatch, 👀 reaction, reply in the same thread.
3. Plain-text `@feanor` and `@factory` (`/(^|\s)@(feanor|factory)\b/i`) both trigger, so old habits and the GitHub path (`issue_comment`) are unchanged.
4. The mention is recognised by a single `isMention(body)` function used by `newReplies`, the Linear dispatch and the GitHub paths in `run-stage.mjs`. It matches plain `@feanor` or `@factory`, or a Linear mention link to the factory app user (matched by the app user's id or profile URL, from config).
5. When the app user is mentioned, Linear sends an agent-session webhook. The relay verifies it, posts a short acknowledgement activity ("Feanor is on it") with the app token, and dispatches `linear-poll` so pickup is fast. If the acknowledgement fails, it still dispatches. Without the ack Linear shows the agent as unresponsive.
6. Existing rules still apply to mention comments: workspace members only (no guests), not from the factory itself, not already 👀-reacted, only after the pickup comment.
7. Waiting stages still take any reply with no mention needed. The `factory` label still starts a run.
8. A bad webhook signature gets 401 and nothing is dispatched. A mention of the app user on an issue the factory has not picked up does nothing beyond the ack.
9. If the app is not configured (secrets unset), the Worker ignores agent webhooks and everything works as it does today.

## Technical design
- **Linear (manual, in README):** create an OAuth app "feanor" (Settings → API → Applications). Enable the webhook for agent session events, pointing at `<worker>/linear-agent`. Install it to the workspace with `actor=app` and scopes `app:mentionable` (add `app:assignable` only if the requester wants it). Use the client-credentials or install flow to get an app access token. Record the app user id.
- **`.factory/runner/run-stage.mjs`:** replace the `MENTION` regex with `isMention(body, env)`. Keep exporting `MENTION` for plain text, built from a single `AGENT_NAMES = ["feanor", "factory"]` list. That list is the one place the handle is defined; the relay Worker gets the primary name from an `AGENT_NAME` var (default `feanor`) for the ack text. Callers at lines ~101, 207 and 231 use `isMention`. The link form is read from `LINEAR_APP_USER_ID` (and the profile URL), so tests can pass it in.
- **`.factory/runner/linear-intake.mjs`:** `newReplies` calls `isMention`. The Linear workflow gets `LINEAR_APP_USER_ID` as a repo variable in `factory.yml`.
- **`.factory/relay/src/index.js`:** new `POST /linear-agent`. It verifies `linear-signature` with `LINEAR_AGENT_WEBHOOK_SECRET` (reusing `verifyLinear`). On `AgentSessionEvent` `created` or `prompted` it posts an `agentActivityCreate` thought with `LINEAR_APP_TOKEN`, then calls `dispatch(env, "linear-poll")`.
- **Secrets (Worker):** `LINEAR_AGENT_WEBHOOK_SECRET`, `LINEAR_APP_TOKEN`. Repo variable: `LINEAR_APP_USER_ID`. The existing `LINEAR_API_KEY` and `/linear` webhook stay.
- **Docs:** README setup section for the app, the picker behavior and the two triggers. Update `wrangler.jsonc` comment listing secrets.
- **Seam for the shared app (follow-up):** the relay reads the webhook secret, app token and app user id through one `agentConfig(env, workspace)` helper that returns them from env today. A multi-tenant version replaces its body only.
- **Extensibility:** `isMention` is the only place that knows what a mention looks like. A Slack path adds its own pattern there.

## Decisions
- **Native app user vs a text keyword (`factory:`).** Chosen by the requester: the app user, since it carries over to Slack and other tools and looks professional. The keyword stays only as plain `@factory` compatibility.
- **Detect the mention by polling the comment link vs using the agent-session webhook payload alone.** Chosen: both. The webhook acks and pokes the poller. The poller keeps the single forwarding path (reactions, threads, dedupe), so the change is small and the existing tests still cover it.
- **Mentionable only vs also assignable.** Chosen: mentionable only (see assumptions).
- **App name `factory` vs `feanor`.** Chosen: `feanor` (requester's suggestion): it matches the repo and project, and avoids confusion with the company Factory. `@factory` stays accepted as an alias so existing habits and the GitHub path don't break.
- **Shared hosted Linear and GitHub apps (requester's goal) in this change vs a follow-up spec.** Chosen: follow-up. A shared app is multi-tenant: an OAuth install flow, per-workspace token and webhook routing storage (for example KV), a GitHub App replacing the personal `GITHUB_TOKEN` (installation tokens, `repository_dispatch` per install), tenant isolation, and an operator who hosts it. That is its own L/XL change with security review. This spec is the first step and is built so it carries over: the app identity (`AGENT_NAMES`, app user id, app token) is read from config, not hard-coded, and the relay's `/linear-agent` handler takes its secrets from one lookup function, so a per-install lookup can replace the env vars later. Doing both at once would delay the working `@feanor` mention. The hand setup in the README is the interim cost.
- **Keep the plain-text match.** Chosen: yes, so nothing breaks and the GitHub comment path is untouched.

## Assumptions
- "Centralising" has two parts. (a) The name and mention logic live in one place (`AGENT_NAMES`, `isMention`): in this spec. (b) One hosted Linear app and one GitHub app that every developer installs instead of creating their own: a real goal of the requester, but a separate change (see Decisions). (Question for requester.)
- The `factory` label, workflow names and `.factory/` directory are not renamed; only the mention handle and the Linear app name are.
- Mentionable only. Assigning issues to `factory` is not needed. (Question for requester.)
- New Worker secrets and a Linear OAuth app are acceptable. (Question for requester.)
- A picked mention is stored in the comment body as a link containing the app user's profile URL or id. I couldn't check a real payload from here, so the implementer must capture one and fix the matcher and its tests to match.
- The agent-session ack is one `thought` activity with fixed text. No further activities (the factory's own comments carry progress).
- One workspace, one app install.

## Out of scope
- Slack or other tool integrations (only the shared `isMention` seam).
- Assigning or delegating issues to `factory`.
- Replacing the polling intake, or streaming progress into the agent session UI.
- Removing plain-text `@factory`.
- Renaming the `factory` label, `.factory/` directory or workflows.
- A hosted Linear app and GitHub App shared by many repos or workspaces, with install flow and per-tenant storage. Planned as a follow-up spec (JOP-37 part 2) once this lands.

## Validation
- Unit: `isMention` matches plain `@feanor` or `@factory`, the Linear mention link, and not `@factoryx`, `email@factory`, or other users' links. `newReplies` forwards a link-mention comment and still skips guests, factory comments and 👀-marked ones. Run with `node --test .factory/runner/*.test.mjs`.
- Unit: relay `/linear-agent` returns 401 on a bad signature, posts the ack and dispatches on a valid `created` event, still dispatches if the ack fails, and ignores events when secrets are unset (`node --test .factory/relay/src/*.test.js`).
- Manual, recorded: in Linear, type `@fac`, pick `factory` in a comment on an in-progress factory issue, finish the message, and see the 👀 reaction and a factory reply.
