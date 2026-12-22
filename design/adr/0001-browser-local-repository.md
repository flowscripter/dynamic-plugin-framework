# 0001: Browser Local Repository Records URLs in IndexedDB

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

`HttpPluginManager` installs a plugin under Bun by writing its bundle into a
local folder and importing the file. A browser has no file system to write to.
It could copy the bundle bytes into IndexedDB and import them from a `blob:` or
`data:` URL, but a module imported that way has a `blob:` or `data:`
`import.meta.url`, so a plugin which loads an asset relative to itself, such as
`fetch(new URL("plugin.wasm", import.meta.url))`, can no longer find it
(flowscripter/dynamic-plugin-framework#160).

## Decision

`IndexedDbPluginRepository` records each installed plugin in IndexedDB, keyed by
`pluginId`, with its original bundle URL as `bundlePath`. Installed plugins are
imported from that URL. Install fetches the bundle once to check that it is
served, and nothing is ever copied into a `blob:` or `data:` URL. The browser's
HTTP cache does the caching.

`HttpPluginManager` installs into the `InstallTarget` interface, which both
`LocalFolderPluginRepository` and `IndexedDbPluginRepository` implement, so the
dependency resolution and the uninstall guard are shared by Bun and browsers.

## Consequences

- A plugin's relative asset URLs keep working, and the host serves assets beside
  the bundle as it would for any module.
- An installed plugin is only usable while its URL serves it (or the HTTP cache
  still holds it). If the URL stops serving, the plugin stays listed and fails to
  load with an error naming the URL.
- Offline use depends on the HTTP cache or a service worker set up by the host.
