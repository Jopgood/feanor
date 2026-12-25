# Breakdown

The requester approved a spec whose Delivery section has more than one step. Turn those steps into the list the runner files as sub-issues of this task's issue. You do not implement anything.

1. Read the spec file on the spec's branch, and its Delivery section.
2. List the steps in the spec's order, one entry per step. Don't add, merge, split or reorder steps: the approved spec decides them.
3. For each step, write:
   - `title`: short, starting with a verb, without the issue identifier. For example "Add the Linear app install and agent sessions".
   - `description`: what the step ships, what it builds on from earlier steps, and how to tell it is done (its part of the spec's Validation section). Write it for a builder who will read only this sub-issue and the spec.
4. Set `spec` to the spec file's path.

The runner creates the sub-issues after you finish, each blocked by the one before, and the handoff tells the requester. Leave `message` empty.

Never create, edit or close issues yourself, on GitHub or where the task was asked.
