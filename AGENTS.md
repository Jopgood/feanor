# Agent guidance

## Checks

Run these before pushing. CI (`.github/workflows/ci.yml`) runs the same ones on pull requests.

```bash
npm install --prefix .factory/runner --no-package-lock
node --test .factory/runner/*.test.mjs
node --test .factory/relay/src/*.test.js
```

Pass the test files, not the folders: Node 22 reads a folder path as a file.
