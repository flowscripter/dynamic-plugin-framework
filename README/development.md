# Development

Install dependencies:

`bun install`

Build (produces `dist/` for Node.js and TypeScript consumers; Bun uses raw source directly):

`bun run build`

Test:

`bun test`

Browser tests (Playwright, headless Chromium and Firefox; run `bunx playwright install chromium firefox` once):

`bun run test:browser`

The browser specs are `tests/browser/*.pw.ts`, a name `bun test` does not collect.
`tests/browser/server.ts` builds `tests/browser/harness.ts` and the plugin fixtures
for the browser and serves them with a plugin manifest.

Format:

`bunx oxfmt`

Lint:

`bunx oxlint index.ts plugin.ts src/ tests/`

Generate HTML API Documentation:

`bunx typedoc index.ts`
