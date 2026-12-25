Find where this change opens a security hole.

- Access: a route, query or function that reads or writes something without checking that the caller may.
- Input from outside that reaches a shell command, a query, a path, a URL, HTML or a template without being checked or escaped.
- Secrets, tokens or personal data in logs, errors, messages, stored rows or the repository.
- Authentication, sessions, signatures and permissions that are weaker than before, or compared or checked wrongly.
- Workflows and configuration that give a token, a job or a role more than it needs, or run code from an untrusted source.

Say who could do what with it. A weakness nobody can reach is not a bug.
