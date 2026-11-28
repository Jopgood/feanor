# Agent guidance

## Checks

Run these before pushing. CI (`.github/workflows/ci.yml`) runs the same ones on pull requests.

```bash
npm install --prefix .factory/runner --no-package-lock
npm install --prefix .factory/relay --no-package-lock
node --test .factory/runner/*.test.mjs
node --test .factory/relay/src/*.test.js
npm ci --prefix console
npm run build --prefix console   # typecheck and build
npm test --prefix console
```

Pass the test files, not the folders: Node 22 reads a folder path as a file.

## Console

`console/` is the web console (Vite, React, Tailwind). Its API is the relay Worker's `/api` routes (`.factory/relay/src/api.js`). Run it with `npm run fixtures` and `npm run dev` in `console/` for seeded data, or see `console/README.md` for the real repo.
