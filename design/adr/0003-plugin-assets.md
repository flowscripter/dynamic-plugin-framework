# 0003: Plugin Assets Listed in the Manifest and Copied Beside the Bundle

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

Under Bun a fetched plugin bundle is imported from a local copy (the cache
folder, or the plugin folder of `LocalFolderPluginRepository`), because Bun
can't import remote modules. A WASM-backed plugin loads its `.wasm` relative to
its own module with `fetch(new URL(wasmPath, import.meta.url))`, so only copying
the bundle leaves the `.wasm` missing and the plugin fails to start (#177).
Browsers import the bundle from its URL and are not affected.

## Decision

- A `HttpManifestPluginRepository` manifest entry lists the files a bundle
  loads relative to itself in `assets`, as paths relative to the bundle. Under
  Bun they are downloaded beside the cached bundle before it is imported, and
  beside the installed bundle by `LocalFolderPluginRepository.storeBundle`.
- Asset paths are restricted to `/`-separated segments of letters, digits and
  `._~@+-`, with no `.` or `..` segments, so neither the local path nor the
  resolved URL can leave the bundle's folder (this also rules out absolute
  paths, URLs, backslashes and percent-encoded `..`).
- `LocalFolderPluginRepository` stores a plugin with assets in its own
  subfolder, so assets with the same name from two plugins can't overwrite each
  other and uninstall removes exactly that plugin's files. Plugins without
  assets keep the flat `<name>@<version>.js` layout.
- With a provenance policy each asset's digest must be a subject of the
  plugin's attestation, verified and recorded like the bundle's.

## Consequences

- WASM plugins keep one build for Bun and browsers, with the `.wasm` as a
  separate file (streaming compilation and caching in browsers).
- `UrlListPluginRepository` has no manifest, so a plain URL plugin can't carry
  assets under Bun.
- A release workflow that attests a plugin must list its assets as subjects as
  well.
