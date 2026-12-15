# Plan: Browser-Ready Plugin Management and a WASM Component Plugin in example-host-webapp

Refs flowscripter/dynamic-plugin-framework#160. Spec: [spec.md](spec.md) (merged in #163).

Nick approved the spec with all three recommended answers to its open questions:

1. The WASM component plugin lives in a new repo, `flowscripter/example-wasm-component-plugin`, made from `template-bun-wasm-rust-library`.
2. The Bun-side `.wasm` cache-folder gap is filed as a separate Bug now (criterion 10).
3. Browser tests run through one opt-in step in the shared `.github` CI.

One correction to the spec: the browser-test step goes in the composite actions `actions/run-bun-tests` and `actions/run-bun-webapp-tests`, not in a file under `.github/workflows/`. The machine token can push it, so Nick doesn't have to.

## Work Packages

Release order follows the repo graph: `.github`, then `dynamic-plugin-framework`, then the new plugin repo, then `example-host-webapp`.

### wp1: Opt-in Browser Tests in Shared CI

- **Repo:** flowscripter/.github
- **Changes:**
  - `actions/run-bun-tests/action.yml`: after `bun test`, two steps that run only when `package.json` has a `test:browser` script (`jq -e '.scripts["test:browser"]'`) and the runner is Linux x64 (`runner.os == 'Linux' && runner.arch == 'X64'`), so the other four matrix runners skip them. The first step runs `bunx playwright install --with-deps chromium firefox`, the second `bun run test:browser`.
  - `actions/run-bun-webapp-tests/action.yml`: the same two steps, after the build and before the behave tests.
  - No new `workflow_call` inputs, so consumers need no change.
- **Criteria:** enables 2, 3, 5 and 7 in CI (those packages check the criteria themselves).
- **Commit type:** `ci` (no release). It reaches every consumer through `v1` when it merges (ADR 0003).
- **Tests:** before merge, point a branch of `dynamic-plugin-framework` at `flowscripter/.github/...@<branch>` with a trivial `test:browser` script, and check the steps run on ubuntu-latest and are skipped on the other runners and in a repo without the script. Revert that branch afterwards.
- **Blocked by:** none.

### wp2: Browser Bundle, Browser Local Repository and Shared Install Logic

- **Repo:** flowscripter/dynamic-plugin-framework
- **Changes:**
  - `src/plugin_manager/util/PluginLoader.ts`, `src/plugin_manager/plugin_repository/UrlPluginSource.ts`, `src/plugin_manager/plugin_repository/UrlListPluginRepository.ts`: replace `import os from "node:os"` with `import * as os from "node:os"` (criterion 1). Make the AC1 test below pass. If another static `node:` import (`node:fs/promises` in `PluginLoader` and `HttpPluginManager`, `node:module` in `PluginLoader`) also breaks `bun build --target browser`, move it into a lazy `await import(...)` inside the Bun-only branch. `HttpPluginManager.uninstall` already does this.
  - `PluginLoader.ts`, non-Bun branch only: return import failures as `Failed to import plugin from <url>: <message>`, with the error as `cause`. Change the import-map hint so it no longer claims the failure came from a missing map entry, because a 404 is also a `TypeError` in browsers (criterion 9). The Bun branch is unchanged.
  - New `src/plugin_manager/plugin_repository/InstallTarget.ts`: the exported `ManifestEntry` type, moved out of `LocalFolderPluginRepository.ts` unchanged so manifests on disk still parse, and an `InstallTarget` interface that extends `VersionedPluginRepository` with `readManifest()`, `writeManifest(entries)`, `storeBundle(descriptor, fetchFn): Promise<string>` (returns the value recorded as `bundlePath`) and `removeBundle(entry): Promise<void>`.
  - `LocalFolderPluginRepository.ts`: implements `InstallTarget`. `storeBundle` and `removeBundle` take over the `mkdir`, `Bun.write`, `safeName` and `unlink` code that is in `HttpPluginManager` today, unchanged, with `node:fs/promises` imported lazily. `readManifest` and `writeManifest` are unchanged.
  - New `src/plugin_manager/plugin_repository/IndexedDbPluginRepository.ts`, which implements `InstallTarget` and `FetchCapable`:
    - The constructor takes `{ databaseName = "flowscripter-plugins" }` and throws `IndexedDB is not available in this runtime` when `globalThis.indexedDB` is undefined (criterion 8). It opens the database lazily, on first use, with one object store `plugins` keyed by `pluginId`, and touches nothing at module load.
    - `storeBundle` fetches the bundle URL once to check that it serves (and to warm the HTTP cache), throws on a non-OK response, and returns the original URL. It never makes a `blob:` or `data:` URL.
    - `removeBundle` does nothing.
    - `getPlugins`, `getPlugin`, `scanForExtensions` and `getExtensionDescriptorFromExtensionEntry` work as in `LocalFolderPluginRepository`, calling `loadPlugin(entry.bundlePath)`. An entry whose URL no longer serves stays in `getPlugins`. `scanForExtensions` skips it with a `console.warn` naming the URL, and `getExtensionDescriptorFromExtensionEntry` rejects with the loader's error (criterion 9).
  - `src/plugin_manager/HttpPluginManager.ts`: the type parameter becomes `InstallTarget` instead of `LocalFolderPluginRepository`. `installOne` keeps its dependency resolution as it is, and replaces the inline file write with `target.storeBundle(...)`. `uninstall` keeps the dependent check and calls `this.local.removeBundle(entry)`. It drops its top-level `node:fs/promises` and `node:path` imports. Existing callers that pass a `LocalFolderPluginRepository` compile and behave as before (criteria 4 and 7).
  - `index.ts`: export `IndexedDbPluginRepository`, and `InstallTarget` and `ManifestEntry` as types. These are additions only.
  - `package.json`: add `@playwright/test` and `fake-indexeddb` as devDependencies, and the script `"test:browser": "playwright test"`.
  - New `playwright.config.ts`: `chromium` and `firefox` projects, `testDir: tests/browser`, and `testMatch: "**/*.pw.ts"`, so `bun test` never picks the browser specs up (it collects `*.spec.*` and `*_test.*`). Its `webServer` runs `tests/browser/server.ts`.
  - New `tests/browser/`:
    - `server.ts`: `Bun.serve` on a free port. It builds `harness.ts` (which imports from `../../index.ts`) with `Bun.build({ target: "browser" })`, builds the existing `ValidPlugin1`/`ValidPlugin2` fixtures plus a fixture that depends on `ValidPlugin1` as browser bundles, and serves them, a `manifest.json` and a URL list.
    - `harness.ts`: exposes the managers on `window` for the specs.
    - `*.pw.ts` specs (see Tests).
  - `README.md`, `README/implementation-details.md`, `.claude/CLAUDE.md`, `design/adr/0001-browser-local-repository.md`: see Distillation.
  - File the Bun-side Bug (criterion 10) in this repo: `fix: remote WASM plugin's .wasm is not copied into the Bun plugin cache folder`, quoting the spike finding, type `Bug`, added to project 4. Link it in a comment on #160.
- **Criteria:** 1, 2, 3, 4, 6 (the "Browser Hosts" text, and the link once #62 exists), 7, 8, 9, 10.
- **Commit type:** `feat` (minor release, 2.4.0).
- **Tests:**
  - Bun: `tests/shared/BrowserBundle_test.ts` runs `Bun.build({ target: "browser" })` on a temp module that imports from `index.ts` and asserts success. It also scans `src/` and asserts that no `import os from "node:os"` is left (criterion 1).
  - Bun: `tests/plugin_manager/plugin_repository/IndexedDbPluginRepository_test.ts` uses `fake-indexeddb`. It covers install records, the original URL kept as `bundlePath`, persistence across new instances on the same database name, `removeBundle`, the constructor error without IndexedDB, and an unreachable URL staying listed (criteria 8 and 9). This keeps patch coverage at or above 80% without the browser run.
  - Bun: `HttpPluginManager_test.ts` and `LocalFolderPluginRepository_test.ts` run as they are, plus one test that a `LocalFolderPluginRepository` install writes the same file name and manifest as before (criterion 4). A test imports `index.ts` with a throwing `globalThis.indexedDB` getter installed, and asserts the getter is never called (criterion 8).
  - Playwright `tests/browser/DefaultPluginManager.pw.ts`: load, register and instantiate through `UrlListPluginRepository` and `HttpManifestPluginRepository` (criterion 2).
  - Playwright `tests/browser/HttpPluginManager.pw.ts`:
    - Install from the manifest, then `page.reload()`. The plugin is still listed and instantiates, and the network log shows the import from the original `http:` URL, with no `blob:` or `data:` import.
    - Uninstall, reload, and the plugin is gone (criterion 3).
    - Install with `includeDependencies` installs the dependency, and uninstalling the dependency first is refused (criterion 7).
    - A 404 after install gives `isValidPlugin: false` and an error naming the URL (criterion 9).
- **Blocked by:** wp1, merged (so `test:browser` runs in CI).

### wp3: WASM-Backed Component Plugin

- **Repo:** flowscripter/example-wasm-component-plugin (new). The repo is created from `template-bun-wasm-rust-library` with the new-flowscripter-repo skill as the first step of this package. If the machine token can't create repos, the implementer asks Nick on the sub-issue. Until the repo exists, the sub-issue is filed in dynamic-plugin-framework with a "Target repo" line, as flowscripter/pluggable-io-framework#62 did.
- **Changes:**
  - `src/lib.rs`: the spike's CRC-32 `ChecksumStore`, from `runtime/spikes/browser-wasm/crate`, exported with wasm-bindgen.
  - `src/lib.ts`: a `Datastore` component built on `ChecksumStore`, loaded through the template's single path (`init({ module_or_path: new URL(wasmPath, import.meta.url) })`, flowscripter/template-bun-wasm-rust-library#147). `dispose()` calls `free()`.
  - `index.ts`: default-exports a `Plugin` built with plugin-api's helper, with `datastoreFactory` set (extension point `FLOWSCRIPTER_DATASTORE`). `sharedModules` declares the `@flowscripter/plugin-api` range.
  - `package.json`:
    - Depends on `@flowscripter/plugin-api`.
    - Adds a build step, `bun build index.ts --target browser --external @flowscripter/plugin-api --outdir dist/browser`, so `dist/browser/` holds `index.js` and the hashed `.wasm` beside it. Both are in the published `files`.
    - Adds `@flowscripter/runtime` as a devDependency for the tests.
- **Criteria:** 5 (the plugin half).
- **Commit type:** `feat` (first release, published to npm by `release-bun-wasm-rust-library`).
- **Tests:**
  - `cargo test` for the CRC-32.
  - Bun: `tests/plugin_test.ts` creates a runtime, creates the datastore through the plugin's factory, registers it, reads the CRC-32 values back, calls `runtime.dispose()`, and asserts that a later call into the store throws (WASM state freed).
  - Bun: `tests/browser_bundle_test.ts`, the template's own, asserts that `dist/browser` has the bundle and the `.wasm` side by side.
- **Blocked by:** none in this plan. It uses released `plugin-api` and `runtime`.

### wp4: WASM Component Demo in example-host-webapp

- **Repo:** flowscripter/example-host-webapp
- **Changes:**
  - `package.json`: depends on `@flowscripter/dynamic-plugin-framework` (at least the wp2 release), `@flowscripter/runtime` and `@flowscripter/plugin-api`. It has `@flowscripter/example-wasm-component-plugin` as a devDependency, used only as a build input.
  - `build.ts`:
    - Copies the plugin's `dist/browser/*` (bundle and `.wasm`) into `dist/plugins/example-wasm-component-plugin/`.
    - Writes `dist/plugins/manifest.json` (the `HttpManifestPluginRepository` format, with `bundleUrl` relative to the page origin).
    - Builds `@flowscripter/plugin-api` as a browser module at `dist/shared/plugin-api.js`.
  - `html/index.html`:
    - Adds `"@flowscripter/plugin-api": "/shared/plugin-api.js"` to the import map that #62 creates.
    - Adds `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'wasm-unsafe-eval'">`. GitHub Pages can't set headers, so the policy has to be a meta tag.
  - New `src/wasm-demo.ts`:
    - Calls `describeSharedModules` for plugin-api.
    - Creates an `HttpPluginManager` with an `HttpManifestPluginRepository` at `/plugins/manifest.json` and an `IndexedDbPluginRepository`.
    - Installs the plugin, then calls `registerExtensions(FLOWSCRIPTER_DATASTORE)` and `instantiate`.
    - Creates the datastore from the factory and registers it with `runtime.registerComponent`, then shows the CRC-32 results on the page. A button calls `runtime.dispose()`.
    - A failed factory, such as one blocked by CSP, is shown as a skipped component.
  - `README.md`: see Distillation.
- **Criteria:** 5, and the link half of 6.
- **Commit type:** `feat` (webapp release and Pages deploy).
- **Tests:**
  - Playwright `tests/browser/wasm-demo.pw.ts`, run through the wp1 webapp step in Chromium and Firefox:
    - The plugin installs, and the page shows the expected CRC-32 values.
    - The `.wasm` request URL sits beside the bundle URL.
    - After the dispose button, the page reports that the store is freed.
  - A second spec loads a copy of the page whose CSP lacks `'wasm-unsafe-eval'`, and asserts the component is reported as skipped.
  - Uses the same `testMatch` convention as wp2.
- **Blocked by:**
  - wp2 and wp3, both released.
  - flowscripter/pluggable-io-framework#62, outside this plan. It creates the repo, the import map and the Playwright setup, and it is on hold now, so this package waits for it.

## Cross-Repo Testing

No repo in this plan has a prerelease channel. `release-bun-library` and `release-bun-wasm-rust-library` release only from `main`, so there is no `@next` to test against. Each package's PR therefore tests against released versions only:

- **wp1:** tested from a branch ref in a consumer, as above. It has no package dependency.
- **wp2:** self-contained. Its browser tests bundle the repo's own source.
- **wp3:** depends only on the released `plugin-api` and `runtime`.
- **wp4:** starts only after wp2 and wp3 are released, so its PR uses the published packages. While developing it, the implementer may use `bun link` in the agent worktree for an unreleased build, but must remove the link before pushing: the PR's `bun.lock` must point at released versions.

## Cascade

1. **wp1:** none (`ci`, reaches consumers through `v1`).
2. **wp2 (dynamic-plugin-framework 2.4.0):** bump PRs in every dependent:
   - `plugin-api`, `pluggable-io-framework`, `dynamic-cli-framework`, `dynamic-cli-framework-api`, `io-plugin-filesystem`, `io-plugin-filesystem-native`, `io-plugin-http`, `io-plugin-s3`, `example-plugin`, `example-host-application` and `flowscripter-io-cli`.
   - Then `runtime` after the `plugin-api` release, and `example-cli` after the `dynamic-cli-framework` and `dynamic-cli-framework-api` releases.

   The change is additive, so these are plain dependency bumps (`chore(deps)`). The end products are a released `example-cli` (the org rule for `dynamic-cli-framework`), `runtime` and `flowscripter-io-cli`.

3. **wp3 (example-wasm-component-plugin 1.0.0):** no dependents except wp4, which takes it in its own PR.
4. **wp4:** the released and deployed `example-host-webapp` is the end product of this change.

## Distillation

- **wp1:** `.github` `.claude/CLAUDE.md` and `docs/repository-layout.md`: a repo opts into browser tests by defining a `test:browser` script. The step runs on Linux x64 only and installs Chromium and Firefox.
- **wp2:**
  - `README/implementation-details.md` "Browser Hosts" gets the points criterion 6 lists:
    - `@flowscripter/plugin-api` in the import map when a plugin imports values from it.
    - `'wasm-unsafe-eval'` in the CSP.
    - The `.wasm` served beside the bundle, with CORS when cross-origin.
    - Using `IndexedDbPluginRepository` with `HttpPluginManager`. After an uninstall the page needs a reload, because `import()` is cached.
  - `README.md` lists `IndexedDbPluginRepository` with the other repositories.
  - `.claude/CLAUDE.md`: the architecture entries for `InstallTarget` and `IndexedDbPluginRepository`, the `bun run test:browser` command, and the `*.pw.ts` convention.
  - New ADR `design/adr/0001-browser-local-repository.md`: installed browser plugins are recorded in IndexedDB and imported from their original URL, never copied into a `blob:` URL, because the copy would break a plugin's relative asset URLs. The HTTP cache does the caching.
- **wp3:** the new repo's `README.md` (what the plugin is, the build outputs in `dist/browser`, the CORS and CSP needs of a host) and `.claude/CLAUDE.md`.
- **wp4:** `example-host-webapp` `README.md` (the WASM demo, the CSP meta tag, the plugin-api import map entry, where the plugin files are served) and `.claude/CLAUDE.md`.

## Risks

- **Other `node:` imports may also break the browser bundle.** The spike checked only `node:os`, and `PluginLoader` also imports `node:module` and `node:fs/promises`. The AC1 test catches this. The fix is the lazy-import fallback described in wp2.
- **Patch coverage gate (80%) on wp2.** The IndexedDB code runs in Bun only through `fake-indexeddb`, and if that falls short the gate fails. CI doesn't count the Playwright runs.
- **wp4 waits on held work.** It is blocked by flowscripter/pluggable-io-framework#62, which is on hold, so criteria 5 and 6 (the link) can't be verified until #62 moves. wp1-wp3 don't wait on it.
- **Repo creation for wp3 may need Nick** if the machine token can't create repos or apply the org settings.

## Open Questions

None. Every acceptance criterion maps to a work package:

| Criterion | Work package                   |
| --------- | ------------------------------ |
| 1         | wp2                            |
| 2         | wp1, wp2                       |
| 3         | wp1, wp2                       |
| 4         | wp2                            |
| 5         | wp1, wp3, wp4                  |
| 6         | wp2 (text), wp4 and #62 (link) |
| 7         | wp1, wp2                       |
| 8         | wp2                            |
| 9         | wp2                            |
| 10        | wp2 (files the Bug)            |
