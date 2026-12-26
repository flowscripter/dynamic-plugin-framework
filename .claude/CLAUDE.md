# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`@flowscripter/dynamic-plugin-framework` - Dynamic plugin framework for Bun based on Javascript Modules and `import()`. Provides runtime discovery and loading of plugins via extension points, modeled on Eclipse's extension framework. Supports Bun and browser runtimes.

## Commands

```bash
# Install
bun install

# Test
bun test

# Browser tests (Playwright, headless Chromium and Firefox; `bunx playwright install chromium firefox` once)
bun run test:browser

# Format (auto-fixes in place)
bun fmt

# Format check
bun fmt --check

# Lint (warnings fail the check)
bun lint --max-warnings=0 index.ts plugin.ts src/ tests/

# Generate HTML API docs
bunx typedoc --readme none index.ts

# Link exported symbol names in README.md and README/*.md to the API docs (after typedoc; see the API Doc Links section of the .github README)
python3 -I ~/projects/flowscripter/.github/actions/api-doc-links/api_doc_links.py --fix

# Type check
bunx tsc --noEmit
```

## Coverage

Line coverage is about 77.6% (`bun test --coverage --coverage-reporter=lcov`, lcov in `coverage/lcov.info`), below the org default of 80%, so `.github/workflows/validate-bun-library-pr.yml` passes `coverage-total-min: 75` to the shared workflow. The patch threshold is the org default. README badges (version, coverage, docs, license) are SVGs on the `badges` branch, written by the release workflow.

## Test Gotchas

- Bun 1.5.0 exits (code 13) on a top-level `await` that never settles, such as `await new Promise(() => {})`, instead of hanging. A script that must hang, like the "kills a hanging command" test in `tests/plugin_manager/NpmPluginManager_test.ts`, keeps the event loop alive with `setInterval(() => {}, 1000)`.

- Provenance tests use real Sigstore material in `tests/fixtures/provenance/`: `sigstore@5.0.3` from npm and its SLSA attestation. The tarball stands in for an attested plugin bundle in `HttpManifestPluginRepository_test.ts`, so verification passes and the following `import()` fails; refusal tests serve a JS plugin with a `globalThis` marker and assert the marker stays unset. Making a passing attestation for a JS module would need a test Sigstore PKI (Fulcio, Rekor, CT log), which isn't worth it.

## Provenance

- User docs: `README/implementation-details.md` Plugin Provenance section (policy, manifest fields, npm flow, browser behaviour, publishing attestations). Decision record: `design/adr/0002-plugin-provenance.md`. The bundled `trusted_root.json` refresh command is in `README/development.md`.
- `src/plugin_manager/provenance/verifyProvenance.ts` uses `@sigstore/verify` (with `@sigstore/bundle`, `@sigstore/core`, `@sigstore/protobuf-specs`) rather than the `sigstore` package, because `sigstore.verify()` always gets its trusted root through TUF; the `Verifier` takes the bundled `trusted_root.json` directly, so no network is used.
- Fulcio certificate extensions (`1.3.6.1.4.1.57264.1.8` issuer, `.12` source repository URI, `.18` build config URI) hold a DER `UTF8String` inside the extension's octet string: parse `ext.valueObj.value` again with `ASN1Obj.parseBuffer`.
- npm plugins: with `provenancePolicy` set on `NpmPluginManager`, `install()` calls `NpmjsPluginRepository.getProvenance()` (the version's `dist.integrity` and the `https://slsa.dev/provenance/v1` bundle from `<registry>/-/npm/v1/attestations/<name>@<version>`), verifies it against the sha512 of `dist.integrity`, and pins the install to that exact version. Nothing is spawned on refusal. After the install the integrity in `bun.lock` (JSONC, `packages[<id>][3]`, read with `Bun.JSONC`) or `package-lock.json` (`packages["node_modules/<id>"].integrity`) must equal the verified one, else the package is removed; the verified integrity goes in `plugin-provenance.json` beside `node_modules`. The manager sets the policy on the local `NpmPluginRepository`, which then skips (scan) or rejects (`getExtensionDescriptorFromExtensionEntry`) any plugin whose recorded version or integrity doesn't match the installed one, without fetching anything. `uninstall()` drops the record entry.
- `HttpManifestPluginRepository` imports `verifyProvenance.ts` lazily (`await import(...)`) only when a policy is set, so a host without a policy never evaluates `@sigstore/*`. The `--target browser` build of `index.ts` still succeeds with it (see `tests/shared/BrowserBundle_test.ts`).

## Plugin Assets

- `HttpManifestPluginRepository` manifest entries may list `assets` (paths relative to the bundle, e.g. a `.wasm`). `VersionedPluginDescriptor.assets` and `ManifestEntry.assets` carry them. User docs: `README/implementation-details.md` Plugin Assets section; decision: `design/adr/0003-plugin-assets.md`.
- `splitAssetPaths` in `src/plugin_manager/util/PluginLoader.ts` validates them (segments of `[A-Za-z0-9._~@+-]`, no `.`/`..`). `loadPlugin`'s 6th argument downloads them beside the cached bundle first; `BundleCheck` gets the asset path as its 4th argument, and `HttpManifestPluginRepository` checks each asset digest against the same attestation (fetched once per load) and records `<asset>.sha256`.
- `LocalFolderPluginRepository.storeBundle` puts a plugin with assets in `<folder>/<base>/<base>.js` plus assets; `removeBundle` removes that subfolder. Without assets the flat layout is unchanged.
- `tests/fixtures/WasmAsset.ts` has a 39-byte WASM module (`answer()` returns 42) and a bundle source that loads it via `import.meta.url`.

## Entry points

The package has two subpath exports targeting different audiences:

- `@flowscripter/dynamic-plugin-framework` (`index.ts`) -- full API for host application authors; includes all interfaces and the two concrete implementations
- `@flowscripter/dynamic-plugin-framework/plugin` (`plugin.ts`) -- plugin author API only; exports `Plugin`, `ExtensionDescriptor`, `ExtensionFactory` without pulling in host implementation

## Architecture

- `index.ts` -- host application entry point; re-exports all interfaces and the two concrete implementations
- `plugin.ts` -- plugin author entry point; re-exports only the three plugin-side interfaces
- `src/api/plugin/` -- `Plugin`, `ExtensionDescriptor`, `ExtensionFactory` interfaces (implemented by plugin authors)
- `src/api/plugin_manager/` -- `PluginManager`, `ExtensionInfo` interfaces (consumed by host applications)
- `src/plugin_manager/DefaultPluginManager.ts` -- concrete `PluginManager` implementation; owns registries and repositories
- `src/plugin_manager/plugin_repository/` -- `PluginRepository` interface, `UrlListPluginRepository` (scans URL lists for plugins), `UrlPluginSource`, `ExtensionEntry`
- `src/plugin_manager/plugin_repository/InstallTarget.ts` -- `InstallTarget` (what `HttpPluginManager` installs into: `readManifest`, `writeManifest`, `storeBundle`, `removeBundle`) and `ManifestEntry`. Implemented by `LocalFolderPluginRepository` (Bun: writes the bundle file) and `IndexedDbPluginRepository` (browser: records in IndexedDB, imports from the original URL, never a `blob:` URL; ADR 0001)
- `src/plugin_manager/registry/` -- `ExtensionPointRegistry` / `ExtensionRegistry` interfaces and `InMemory*` implementations
- `src/plugin_manager/util/PluginLoader.ts` -- dynamic `import()` helper used by repositories; preflights fetched bundles and checks `Plugin.sharedModules` ranges
- `src/shared/SharedModules.ts` -- process-global registry (`registerSharedModules` via Bun virtual modules, `describeSharedModules` for browsers); `src/shared/Runtime.ts` -- `isBunRuntime()` (spied in tests; the `Bun` global cannot be stubbed)
- `tests/fixtures/` -- valid and invalid plugin fixtures used by unit tests
- `tests/plugin_manager/` -- unit tests mirroring the `src/plugin_manager/` structure
- `tests/shared/BrowserBundle_test.ts` -- `Bun.build({ target: "browser" })` of a module importing `index.ts` must succeed with no logs. Under the browser target a default import of `node:os` or `node:process` fails (the polyfills have no default export): use `import * as os from "node:os"`, the global `process`, or a lazy `await import()` in a Bun-only path
- `tests/browser/` -- Playwright specs named `*.pw.ts` (so `bun test` never collects them); `server.ts` builds `harness.ts` (exposes the framework on `window.harness`) and the fixtures for the browser and serves them with a manifest; each `HttpPluginManager` spec uses its own token so parallel runs don't share a vanishing-plugin URL. CI runs `test:browser` on Linux x64 only (the shared `run-bun-tests` action detects the script)
- `tests/plugin_manager/plugin_repository/IndexedDbPluginRepository_test.ts` -- uses `fake-indexeddb` (`globalThis.indexedDB = new IDBFactory()` per test, deleted afterwards; don't import `fake-indexeddb/auto`, which would leave IndexedDB defined for the other test files)
- `tests/shared/CompiledHost_test.ts` -- functional test: compiles a host with `bun build --compile` (generated sources and a fake shared package in a temp dir) and loads an `--external` bundle served over HTTP into a cache folder with no `node_modules`

### Key flow

1. Host calls `pluginManager.registerExtensions(EXTENSION_POINT_ID)` -- scans all repositories
2. Host calls `pluginManager.getRegisteredExtensions(EXTENSION_POINT_ID)` -- returns `ExtensionInfo[]`
3. Host selects an entry and calls `pluginManager.instantiate(handle, hostData)` -- dynamic imports plugin, invokes factory
4. After installing a plugin, host calls `pluginManager.refresh()` -- rescans every registered extension point and registers only unknown handles (add-only: upgrades and removals need a process restart because `import()` is cached; `?v=` cache-busting does not work for `file://` in Bun)
