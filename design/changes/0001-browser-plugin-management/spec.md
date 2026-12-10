# Browser-Ready Plugin Management and a WASM Component Plugin in example-host-webapp

Refs flowscripter/dynamic-plugin-framework#160

## Problem

The browser WASM spike (flowscripter/runtime#45, `spikes/browser-wasm/README.md`) showed that the runtime runs a WASM-backed component unchanged in Bun, Chromium and Firefox, and that `DefaultPluginManager` loads URL-served plugins in a browser. Two things stop a browser host from using this framework today:

- The main entry point does not bundle for the browser. `PluginLoader`, `UrlPluginSource` and `UrlListPluginRepository` use `import os from "node:os"`, and Bun's browser polyfill for `node:os` has no default export, so `bun build --target browser` fails for anything that imports from the main entry point.
- There is no browser install and uninstall path. `HttpPluginManager` writes and deletes bundle files with `node:fs/promises` and `Bun.write`, and `LocalFolderPluginRepository` keeps its manifest with `Bun.file`.

There is also no working example. The README's "Host Webapp" link points at a repo that does not exist yet, and "Browser Hosts" in `README/implementation-details.md` lacks the WASM points the spike found.

## Acceptance Criteria

1. `bun build --target browser` of a module that imports from the `@flowscripter/dynamic-plugin-framework` main entry point succeeds, checked by a test in CI. No default import of `node:os` remains in `src/`.
2. In headless Chromium and Firefox, `DefaultPluginManager` loads, registers and instantiates an extension from a URL-served plugin through both `UrlListPluginRepository` and `HttpManifestPluginRepository`, checked by a test in CI.
3. In headless Chromium and Firefox, `HttpPluginManager` with the browser local repository installs a plugin from an `HttpManifestPluginRepository`. After a page reload the installed plugin is still listed and loadable, and it is imported from its original URL (not a `blob:` or `data:` URL). Uninstall removes it, and after another reload it is no longer listed. Checked by a test in CI.
4. The existing Bun test suite passes unchanged, and `HttpPluginManager` with `LocalFolderPluginRepository` behaves as before. The existing public API is unchanged; the browser local repository is an addition.
5. `example-host-webapp` installs a WASM-backed component plugin (Rust compiled to WASM, loading its `.wasm` with `fetch(new URL(wasmPath, import.meta.url))`) through `HttpManifestPluginRepository` and the browser local repository, registers its component with the runtime, and the runtime uses it. `runtime.dispose()` frees the plugin's WASM state. A Playwright test asserts this in Chromium and Firefox in CI. The page's CSP includes `'wasm-unsafe-eval'`, and the `.wasm` is served beside the plugin bundle.
6. The "Host Webapp" link in this repo's `README.md` resolves to a working repo. "Browser Hosts" in `README/implementation-details.md` covers: `@flowscripter/plugin-api` in the import map when a plugin imports values from it, `'wasm-unsafe-eval'` in the CSP, the `.wasm` served beside the bundle (with CORS headers when cross-origin), and how to use the browser local repository with `HttpPluginManager`.
7. (proposed) In a browser, `HttpPluginManager` installs a plugin's dependencies when asked to (`includeDependencies`) and refuses to uninstall a plugin another installed plugin depends on, the same as under Bun. Checked by a test in CI.
8. (proposed) Importing the main entry point under Bun does not touch IndexedDB. Constructing or using the browser local repository where IndexedDB is not available fails with an error that says so.
9. (proposed) If an installed plugin's original URL no longer serves it, the plugin is still listed, and loading it reports `isValidPlugin: false` with an error naming the URL, instead of throwing.
10. (proposed) The Bun-side gap (a remote plugin's bundle is copied into the cache folder without its `.wasm`) is filed as a separate Bug in this repo and linked from #160.

## Non-goals

- Changing Bun behaviour or the existing public API.
- WASM threads, `SharedArrayBuffer` and cross-origin isolation (design notes only, in the spike README).
- `NpmPluginManager` and `NpmPluginRepository` in the browser.
- Fixing the Bun-side `.wasm` cache-folder gap (criterion 10 only files it).
- Creating the `example-host-webapp` repo, its import map and its pluggable-io-framework-api fixture: flowscripter/pluggable-io-framework#62 does that.
- Copying plugin bytes into browser storage or importing from `blob:` URLs: that breaks a component's relative `.wasm` URL. The HTTP cache does the caching.

## Affected Repos

- **flowscripter/dynamic-plugin-framework** (home): the `node:os` import fix, the browser local repository, `HttpPluginManager` accepting it with its dependency resolution shared with the Bun path, browser tests, and the README changes (criteria 1-4 and 6-10). The change is additive, so its dependents in the repo graph (`plugin-api`, `pluggable-io-framework`, `dynamic-cli-framework`, `dynamic-cli-framework-api`, the `io-plugin-*` repos, `example-*` and `flowscripter-io-cli`) need only the usual cascade bump. `plugin-api` and through it `runtime` pick up the browser-bundleable entry point from that bump.
- **flowscripter/example-host-webapp** (criterion 5): does not exist yet. flowscripter/pluggable-io-framework#62 creates it from `template-bun-webapp`, so the demo is blocked by #62. It uses `runtime` (component registration and `dispose()`) and this repo's `HttpPluginManager`, and its import map adds `@flowscripter/plugin-api`.
- **The WASM-backed component plugin** (criterion 5): depends on `plugin-api` for the component API, and follows the loading path that flowscripter/template-bun-wasm-rust-library#147 put in that template (single `fetch(new URL(...))` path, `free()` in `dispose()`). Where it lives is open question 1.
- **flowscripter/.github**: no shared workflow installs a browser or runs Playwright today (`check-bun-source` runs `bun test` only, and `template-bun-webapp` has no browser step either), so criteria 2, 3, 5 and 7 need a shared browser-test step. That is a workflow-file change, which only Nick can push. See open question 3.
- **flowscripter/runtime** and **flowscripter/plugin-api**: no code change expected. The spike ran the runtime unchanged in both browsers.

## Open Questions

1. **Where does the WASM component plugin live?** Recommended: a new repo (for example `example-wasm-component-plugin`) made from `template-bun-wasm-rust-library`, so the existing Rust and WASM workflows build, test and release it, and `example-host-webapp` serves its published bundle and `.wasm` with a manifest. The alternative, a fixture crate inside `example-host-webapp`, would need a Rust toolchain in the webapp workflows, which `template-bun-webapp` does not have.
2. **Should the Bun-side `.wasm` cache-folder gap be filed now?** Recommended: yes, as a separate Bug in this repo (criterion 10), since it was found by reading and the fix (fetch the assets too, or require inlined `.wasm`) is a Bun loader change outside this issue's scope.
3. **How do browser tests run in CI?** Recommended: one opt-in step in the shared Bun library and Bun webapp validation workflows in `flowscripter/.github` that installs Playwright's Chromium and Firefox and runs a `test:browser` package script when the repo defines one. flowscripter/pluggable-io-framework#62 needs the same step for its Playwright criterion, so it is added once and Nick pushes it before the browser-test work in this repo and in `example-host-webapp` can pass CI.
