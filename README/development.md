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

`bun fmt`

Format check:

`bun fmt --check`

Lint (warnings fail the check):

`bun lint --max-warnings=0 index.ts plugin.ts src/ tests/`

Formatting and linting use Bun's built-in `bun fmt` and `bun lint` with their default style and rules. Lint warnings fail the check, as they do in CI.

Generate HTML API Documentation:

`bunx typedoc index.ts`

Refresh the bundled Sigstore trusted root (used for plugin provenance verification when the
provenance policy doesn't give its own `trustedRoot`):

`curl -fsSL -o src/plugin_manager/provenance/trusted_root.json https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json`

The provenance test fixtures in `tests/fixtures/provenance/` are `sigstore@5.0.3` from npm and its
SLSA provenance attestation from `https://registry.npmjs.org/-/npm/v1/attestations/sigstore@5.0.3`.
