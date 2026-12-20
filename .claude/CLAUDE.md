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

# Format (auto-fixes in place)
bunx oxfmt

# Lint
bunx oxlint index.ts plugin.ts src/ tests/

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
- `src/plugin_manager/registry/` -- `ExtensionPointRegistry` / `ExtensionRegistry` interfaces and `InMemory*` implementations
- `src/plugin_manager/util/PluginLoader.ts` -- dynamic `import()` helper used by repositories; preflights fetched bundles and checks `Plugin.sharedModules` ranges
- `src/shared/SharedModules.ts` -- process-global registry (`registerSharedModules` via Bun virtual modules, `describeSharedModules` for browsers); `src/shared/Runtime.ts` -- `isBunRuntime()` (spied in tests; the `Bun` global cannot be stubbed)
- `tests/fixtures/` -- valid and invalid plugin fixtures used by unit tests
- `tests/plugin_manager/` -- unit tests mirroring the `src/plugin_manager/` structure
- `tests/shared/CompiledHost_test.ts` -- functional test: compiles a host with `bun build --compile` (generated sources and a fake shared package in a temp dir) and loads an `--external` bundle served over HTTP into a cache folder with no `node_modules`

### Key flow

1. Host calls `pluginManager.registerExtensions(EXTENSION_POINT_ID)` -- scans all repositories
2. Host calls `pluginManager.getRegisteredExtensions(EXTENSION_POINT_ID)` -- returns `ExtensionInfo[]`
3. Host selects an entry and calls `pluginManager.instantiate(handle, hostData)` -- dynamic imports plugin, invokes factory
4. After installing a plugin, host calls `pluginManager.refresh()` -- rescans every registered extension point and registers only unknown handles (add-only: upgrades and removals need a process restart because `import()` is cached; `?v=` cache-busting does not work for `file://` in Bun)
