Find where this change breaks something that works today.

- Callers of changed functions, routes, types, settings and files, inside the repository and out. Does each still get what it expects?
- Behaviour that was removed or changed without the request asking for it: a default, an error, an order, a limit.
- Data written before this change, read after it, and the other way round: stored state, database rows, saved settings.
- Edge cases the old code handled: empty, missing, very large, repeated, at the same time, or failing halfway.
- Errors that are now swallowed, or thrown where they weren't.
- Tests changed so that they pass, rather than because the behaviour was meant to change.
