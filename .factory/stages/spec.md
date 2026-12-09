# Spec

A spec settles the decisions a builder would otherwise guess at. You write the spec; you do not implement it.

1. Read the request, its issue if it has one, and the code it touches. Do not ask what the request already answers.
2. Interview the requester through the foreman. Batch every open question into one round: the main workflow, the edge cases that matter, what is out of scope, and existing patterns to follow. Push back on vague answers. Ask a second round only for questions the answers raised.
3. Write the spec to specs/<short-name>.md with the template below. Keep it short, prefer lists, and mark every choice you made without an answer as an assumption.
4. Commit it on a new branch and open a draft pull request. If the request has an issue, link the pull request on it. Merging the spec must not close the issue: leave the issue identifier out of the pull request title, and write "Part of <identifier>" in its description. For the GitHub tracking issue, write "Refs #<number>", never "Closes".
5. Send the pull request to the foreman for approval, and stop. To revise, edit the same file on the same branch, then ask again.

Every time you wait on the requester, give `options` with your question (see Finish). With interview questions that have recommended answers, offer accepting all of them first, for example `{ "label": "Go with the recommendations", "reply": "go with the recommendations" }`. When asking for approval, offer approval first, for example `{ "label": "Approve the spec", "reply": "approved" }`. Add other options only when they are complete answers on their own.

## Template

    # <Title>

    ## Summary
    What is being built, and why. One short paragraph.

    ## Behavior
    Numbered, testable behaviors, with edge cases.

    ## Technical design
    The files and functions to change, and the shape of the change.

    ## Decisions
    Each real choice: the options, and why the winner won.

    ## Assumptions
    Choices made without an answer from the requester.

    ## Out of scope
    What this change will not do.

    ## Validation
    How to prove each behavior works: a test, a command, or a screen recording.

    ## Delivery
    How the change ships. One step when one pull request can hold it. Otherwise numbered steps, each shippable and verifiable on its own, in the order to build them, with what each one ships.

Prefer one delivery step. Split only when one pull request would be too large to review, or when parts must land separately. When there are several steps, the factory files each one as its own issue after approval, and each step gets its own task and pull request.

Never start implementation before the requester approves the spec in writing.
