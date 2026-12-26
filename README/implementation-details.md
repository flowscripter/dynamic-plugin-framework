# Implementation Details

The package provides two entry points depending on use case.

**Plugin Authors**

Only the plugin-side interfaces are required. Import from the
`/plugin` subpath to keep the host implementation out of your module graph.
For example:

```typescript
import type {
  Plugin,
  ExtensionDescriptor,
  ExtensionFactory,
  PluginDependency,
  VersionedPlugin,
} from "@flowscripter/dynamic-plugin-framework/plugin";
```

_NPM Based Plugin Loading_

When building a plugin that will be consumed via `node_modules` (i.e.
using an [`NpmPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/NpmPluginRepository.html) in the host application) transpile with `tsc`:

```json
{
  "compilerOptions": {
    "outDir": "dist",
    "rootDir": ".",
    "declaration": true,
    "rewriteRelativeImportExtensions": true
  },
  "include": ["index.ts", "src/**/*.ts"]
}
```

This mirrors the source tree into `dist/`, rewrites relative `.ts` imports
to `.js`, and leaves bare specifiers (e.g.
`@flowscripter/dynamic-plugin-framework`) completely untouched
so they resolve via `node_modules` at runtime. Mark host-supplied packages as
`peerDependencies` in the plugin `package.json` and let
regular `dependencies` resolve from `node_modules` the same way.

_URL Based Plugin Loading_

If the plugin is meant to be fully self-contained and loaded via URL/CDN rather
than `node_modules` (i.e. using a [`UrlListPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/UrlListPluginRepository.html) in the host
application) then bundle (e.g. `bun build`). A host-supplied package which
is only referenced via `import type` is fully erased at compile time, so it
can be marked `--external` and `peerDependency` as a guardrail. A host-supplied
package with a real value import (for example a class used with `instanceof`
across the plugin boundary) can also be marked `--external` and
`peerDependency`, provided the host supplies it with [`registerSharedModules`](https://flowscripter.github.io/dynamic-plugin-framework/functions/registerSharedModules.html)
(see [Shared Modules](#shared-modules)). Any other package with a value import
must stay bundled.

A bundled plugin only needs `.d.ts` files when the bundle itself is imported
directly by other code (for example tests) rather than loaded by URL.

A bundle is loaded at runtime and is not imported as a package dependency, so
it does not need type declarations. If the same package is also imported
directly by tests or other code (for example, to use the exported types or
classes of a plugin), also emit `.d.ts` files (for example `tsc` with
`declaration: true` into `dist/`) and point the `types` field and the `types`
condition of `exports` at them. A bundle-only package without declarations is
imported as an untyped module in that case.

**Host Application Authors**

Import from the main entry point, which exposes
the full API including concrete implementations. For example:

```typescript
import {
  DefaultPluginManager,
  NpmjsPluginRepository,
  NpmPluginRepository,
  NpmPluginManager,
} from "@flowscripter/dynamic-plugin-framework";
import type {
  ExtensionInfo,
  PluginManager,
} from "@flowscripter/dynamic-plugin-framework";
```

## Shared Modules

A plugin loaded from a fetched file ([`UrlListPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/UrlListPluginRepository.html),
[`HttpManifestPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpManifestPluginRepository.html), [`HttpPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpPluginManager.html)) lives in a cache folder with
no `node_modules`, so a bare import which the bundler left external (for
example `@flowscripter/pluggable-io-framework-api`) cannot be resolved. A plugin
installed under a separate prefix has the same problem in a different form: it
resolves its own second copy of the package, so `instanceof` fails across the
plugin boundary. The host solves both by supplying the module itself.

Shared modules are an in-process feature: they work only when the plugin runs
in the same process (and the same JavaScript realm) as the host. A plugin which
runs behind a Worker or process boundary cannot share module instances with the
host, so it must bundle its own dependencies and exchange plain data with the
host instead.

### Bun Hosts

The host registers the module namespaces once at startup, before any plugin
which imports them is loaded:

```typescript
import { registerSharedModules } from "@flowscripter/dynamic-plugin-framework";
import * as ioApi from "@flowscripter/pluggable-io-framework-api";
import pkg from "@flowscripter/pluggable-io-framework-api/package.json" with { type: "json" };

registerSharedModules({
  "@flowscripter/pluggable-io-framework-api": {
    version: pkg.version,
    exports: ioApi,
  },
});
```

Any plugin (fetched or from `node_modules`) which imports that specifier then
receives the host's namespace. This is implemented with Bun virtual modules
(`Bun.plugin` and `build.module`), which work in plain `bun`, `bun test` and
`bun build --compile` executables, from any working directory.
`tests/shared/CompiledHost_test.ts` covers the compiled case: it builds a host
with `bun build --compile`, serves a bundle built with `--external`, and checks
that the bundle loads with `instanceof` intact when the host registers the
module, and is rejected by the preflight when it does not.

Rules and limits:

- Registration is process-global.
- Register before the first plugin which imports the specifier is loaded. Bun
  cannot replace a virtual module once it has been imported, so registering the
  same specifier again with a different `exports` object throws. Registering the
  same object again is a no-op.
- Matching is exact. `pkg/sub` must be registered separately from `pkg`.
- The registered value is a snapshot of the namespace object. Later
  reassignment of a `let` export is not reflected.
- [`registerSharedModules`](https://flowscripter.github.io/dynamic-plugin-framework/functions/registerSharedModules.html) throws when not running under Bun.
- The `version` is supplied by the host. The framework does not read it.

### Fetched Bundle Preflight

Before a fetched bundle is imported, its imports are scanned with
`Bun.Transpiler.scanImports`. A bare import which is not a Node or Bun builtin
and is not registered is rejected: `loadPlugin` returns `isValidPlugin: false`
with an error naming the specifier. This stops Bun resolving (or auto-installing)
an unrelated npm package of the same name, and replaces a confusing resolution
failure with a message pointing at [`registerSharedModules`](https://flowscripter.github.io/dynamic-plugin-framework/functions/registerSharedModules.html).

- The check runs on every load, so registering a module after a failed load
  makes the same cached file load.
- Plugins imported from a local path or `node_modules` are not preflighted. Their
  bare imports resolve from their own tree, or from the registry if registered.
- `import(variable)` cannot be scanned and is not checked. The preflight is a
  guard against unresolved externals, not a security boundary.
- A bundle which relied on Bun auto-installing a package at import time is
  rejected.

### Declaring Required Versions

A plugin may declare the host modules it needs and the supported semver range:

```typescript
import type { Plugin } from "@flowscripter/dynamic-plugin-framework/plugin";

const plugin: Plugin = {
  extensionDescriptors: [/* ... */],
  sharedModules: { "@flowscripter/pluggable-io-framework-api": "^3.0.0" },
};
```

After the module is imported each entry is checked against the host. The plugin
is invalid (`loadPlugin` returns `isValidPlugin: false`) if the host has not
declared the module, the range is not a valid semver range, or the host version
does not satisfy the range (prereleases are included). If the host registered
the module without a `version` the plugin is accepted and a warning is logged. A
plugin which declares nothing is not checked, and version skew then surfaces as
a link error on a missing export. The declaration is read after the module is
evaluated, so it is the preflight which blocks an unregistered import.

### Browser Hosts

[`registerSharedModules`](https://flowscripter.github.io/dynamic-plugin-framework/functions/registerSharedModules.html) is not available in a browser. Use a native import map
declared before any module script which depends on it:

```html
<script type="importmap">
  {
    "imports": {
      "@flowscripter/pluggable-io-framework-api": "/shared/pluggable-io-framework-api.js"
    }
  }
</script>
```

A plugin built with `--external @flowscripter/pluggable-io-framework-api` then
resolves the bare specifier through the map in a plain `import(url)`. In a
runtime without `Bun`, `loadPlugin` imports the URL directly (the browser
caches over HTTP) and does not scan the source. Any import failure, such as an
unresolved specifier or a bundle URL which no longer serves (both are a
`TypeError` in browsers), is returned as `isValidPlugin: false` with the error
`Failed to import plugin from <url>: <message>`, the browser's error as its
`cause`.

The host declares the versions of the modules supplied by the import map so
that `sharedModules` ranges can be checked:

```typescript
import { describeSharedModules } from "@flowscripter/dynamic-plugin-framework";

describeSharedModules({ "@flowscripter/pluggable-io-framework-api": "3.1.0" });
```

Rules and limits:

- One class identity: the module URL in the import map must be the module the
  host itself imports. The host's own bundle must treat the package as external
  and import it through the same specifier. A host which bundles its own copy
  has two copies and `instanceof` fails again.
- An import map must be defined before the first module script which depends on
  it. A map added later only affects specifiers not already resolved and cannot
  override an existing mapping.
- Check `HTMLScriptElement.supports("importmap")`. A fallback for browsers without
  import map support is the responsibility of the host.
- Blob and data URL modules also resolve through the document's import map.
- The unit tests cover the Bun-less loader branch and the range check. The
  Playwright tests (`bun run test:browser`) load, install and instantiate plugins
  in headless Chromium and Firefox, but their fixtures have no bare imports, so
  import map resolution itself is not exercised.

A plugin which imports values (not only types) from `@flowscripter/plugin-api`,
such as its helper for building a [`Plugin`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/Plugin.html), needs `@flowscripter/plugin-api` in
the import map too, mapped to the same module the host uses.

A plugin backed by WASM loads its `.wasm` relative to its own bundle, with
`fetch(new URL(wasmPath, import.meta.url))`. The host therefore:

- serves the `.wasm` beside the bundle, at the path the bundle expects. When the
  plugin is served from another origin, both the bundle and the `.wasm` need CORS
  headers (`Access-Control-Allow-Origin`).
- allows WASM compilation in its Content Security Policy with
  `'wasm-unsafe-eval'` in `script-src`, for example
  `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'wasm-unsafe-eval'">`
  where the host can't set headers.

#### Installing Plugins in a Browser

[`HttpPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpPluginManager.html) installs into any [`InstallTarget`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/InstallTarget.html). Under Bun that is a
[`LocalFolderPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/LocalFolderPluginRepository.html); in a browser it is an [`IndexedDbPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/IndexedDbPluginRepository.html):

```typescript
import {
  HttpManifestPluginRepository,
  HttpPluginManager,
  IndexedDbPluginRepository,
} from "@flowscripter/dynamic-plugin-framework";

const remote = new HttpManifestPluginRepository({
  manifestUrl: "/plugins/manifest.json",
  name: "plugins",
  cacheFolder: "unused-in-a-browser",
});
const manager = new HttpPluginManager(
  [remote],
  new IndexedDbPluginRepository(),
);

for await (const descriptor of manager.search({ text: "my-plugin" })) {
  await manager.install(descriptor, { includeDependencies: true });
}
await manager.registerExtensions(EXTENSION_POINT);
```

- [`IndexedDbPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/IndexedDbPluginRepository.html) records each installed plugin in the IndexedDB
  database `flowscripter-plugins` (set `databaseName` to use another), opened on
  first use. Its constructor throws `IndexedDB is not available in this runtime`
  where there is no IndexedDB, and importing the package never touches it.
- Install fetches the bundle once to check that it serves, then records its
  original URL. Installed plugins are imported from that URL, never from a copy in
  a `blob:` or `data:` URL, so a plugin's relative asset URLs (such as its `.wasm`)
  keep working. The browser's HTTP cache does the caching
  ([ADR 0001](../design/adr/0001-browser-local-repository.md)).
- An installed plugin whose URL no longer serves stays listed. Scanning skips it
  with a `console.warn` naming the URL, and instantiating it rejects with the
  loader's error.
- Dependencies and the uninstall guard work as under Bun. After an uninstall the
  page needs a reload before the plugin is gone from memory, because `import()`
  is cached.

## Plugin Assets

A plugin bundle can load other files relative to its own URL, such as the
`.wasm` of a WASM-backed plugin (`bun build` emits an imported `.wasm` as a
separate file, which the bundle loads with
`fetch(new URL(wasmPath, import.meta.url))`). Under Bun a fetched bundle is
imported from a local copy, so those files must be copied too. A manifest entry
of [`HttpManifestPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpManifestPluginRepository.html) lists them in `assets`, as paths relative
to the bundle:

```json
[
  {
    "bundleUrl": "https://example.com/plugins/my-plugin.js",
    "assets": ["my-plugin-4swqeqke.wasm"],
    "name": "my-plugin",
    "version": "1.2.0",
    "extensionPoints": ["my-extension-point"]
  }
]
```

- Each asset is fetched from its path resolved against `bundleUrl`
  (`https://example.com/plugins/my-plugin-4swqeqke.wasm` above).
- Under Bun, scanning or instantiating the plugin downloads each asset beside
  the cached bundle in `cacheFolder` before the bundle is imported. An asset
  already in the cache is not downloaded again.
- [`HttpPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpPluginManager.html) passes the assets to
  [`LocalFolderPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/LocalFolderPluginRepository.html) on install. A plugin with assets is stored in
  its own subfolder, `<pluginFolderPath>/<scope>__<name>@<version>/`, with the
  bundle and its assets, so two plugins' assets can't collide. Uninstalling
  removes the subfolder. A plugin without assets is stored as before, as
  `<pluginFolderPath>/<scope>__<name>@<version>.js`.
- A path is a `/`-separated relative path whose segments use only letters,
  digits and `._~@+-`. Absolute paths, URLs, `.` and `..` segments, backslashes,
  query strings and percent-encoding are rejected, so an asset can't be written
  outside the bundle's folder. A plugin with an invalid asset path is treated as
  invalid: scanning skips it and installing it throws.
- With a [provenance policy](#manifest-plugins) each asset must be covered by
  the plugin's attestation too.
- In a browser `assets` is ignored: the bundle is imported from its own URL, so
  its relative URLs already resolve (see [Browser Hosts](#browser-hosts)), and
  [`IndexedDbPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/IndexedDbPluginRepository.html) stores nothing but a record.
- [`UrlListPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/UrlListPluginRepository.html) has no manifest, so under Bun a plugin loaded from
  a plain URL can't carry assets. Use a manifest, or inline the asset into the
  bundle.
- npm plugins need nothing: the whole package is installed in `node_modules`.

## Plugin API

The following diagram provides an overview of the [`Plugin`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/Plugin.html) API:

```mermaid
classDiagram
    class Plugin {
        <<interface>>
        pluginData: any
    }

    class ExtensionDescriptor {
        <<interface>>
        extensionPoint
        extensionData: any
    }

    class ExtensionFactory {
        <<interface>>
        create(hostData: any) Extension
    }

    Plugin --> "1..*" ExtensionDescriptor: extensionDescriptors
    ExtensionDescriptor --> ExtensionFactory: factory
```

A [`VersionedPlugin`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/VersionedPlugin.html) extends [`Plugin`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/Plugin.html) with metadata that can be used by versioned repositories and installers without loading the plugin module:

```mermaid
classDiagram
    class Plugin {
        <<interface>>
        extensionDescriptors: ExtensionDescriptor[]
        pluginData: Map~string,string~
    }

    class VersionedPlugin {
        <<interface>>
        scope: string
        name: string
        version: string
        dependencies: PluginDependency[]
    }

    class PluginDependency {
        <<interface>>
        scope: string
        name: string
        versionRange: string
    }

    Plugin <|-- VersionedPlugin
    VersionedPlugin --> "0..*" PluginDependency : dependencies
```

## PluginRepository API

The framework provides a hierarchy of [`PluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/PluginRepository.html) interfaces. The base interface is extended by [`VersionedPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/VersionedPluginRepository.html) (for repos with version metadata in a backing store) and further by [`MarketplacePluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/MarketplacePluginRepository.html) (for remote marketplaces):

```mermaid
classDiagram
    direction TB

    class PluginRepository {
        <<interface>>
        getPlugins() AsyncIterable~PluginDescriptor~
        scanForExtensions(extensionPoint) AsyncIterable~ExtensionEntry~
        getExtensionDescriptorFromExtensionEntry(entry) ExtensionDescriptor
    }

    class VersionedPluginRepository {
        <<interface>>
        getPlugins() AsyncIterable~VersionedPluginDescriptor~
    }

    class MarketplacePluginRepository {
        <<interface>>
        name: string
        description: string
        author: string
        url: string
        search(query) AsyncIterable~VersionedPluginDescriptor~
    }

    class UrlListPluginRepository {
        constructor(urlsAndExtensionPoints, cacheFolder?)
    }

    class NpmPluginRepository {
        constructor(nodeModulesPath, packageJsonNamespace)
    }

    class InstallTarget {
        <<interface>>
        readManifest() ManifestEntry[]
        writeManifest(entries) void
        storeBundle(descriptor, fetch) string
        removeBundle(entry) void
    }

    class LocalFolderPluginRepository {
        constructor(pluginFolderPath, manifestFileName)
    }

    class IndexedDbPluginRepository {
        constructor(databaseName?)
    }

    class NpmjsPluginRepository {
        constructor(name, registryUrl, packageJsonNamespace)
    }

    class HttpManifestPluginRepository {
        constructor(manifestUrl, name, cacheFolder, provenancePolicy?)
    }

    PluginRepository <|-- VersionedPluginRepository
    PluginRepository <|-- UrlListPluginRepository
    VersionedPluginRepository <|-- MarketplacePluginRepository

    VersionedPluginRepository <|.. NpmPluginRepository
    VersionedPluginRepository <|-- InstallTarget
    InstallTarget <|.. LocalFolderPluginRepository
    InstallTarget <|.. IndexedDbPluginRepository
    MarketplacePluginRepository <|.. NpmjsPluginRepository
    MarketplacePluginRepository <|.. HttpManifestPluginRepository

    class PluginDescriptor {
        <<interface>>
        pluginId: string
        pluginData: Map~string,string~
        extensionPoints: string[]
    }

    class VersionedPluginDescriptor {
        <<interface>>
        scope: string
        name: string
        version: string
        dependencies: PluginDependency[]
    }

    PluginDescriptor <|-- VersionedPluginDescriptor
    PluginDescriptor <.. PluginRepository : yields
    VersionedPluginDescriptor <.. VersionedPluginRepository : yields
```

## PluginInstaller API

[`PluginInstaller`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/PluginInstaller.html) provides the base install/uninstall contract for transferring plugins between repositories:

```mermaid
classDiagram
    class PluginInstaller {
        <<interface>>
        install(descriptor, source, target) void
        uninstall(pluginId, target) void
    }
```

## PluginManager API

[`DefaultPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/DefaultPluginManager.html) handles standard plugin discovery and instantiation. [`MarketplacePluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/MarketplacePluginManager.html) extends the [`PluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/PluginManager.html) API with search, install, uninstall, and update checking, delegating standard manager methods to an internal [`DefaultPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/DefaultPluginManager.html) backed by the local repository:

```mermaid
classDiagram
    class PluginManager {
        <<interface>>
        registerExtensions(extensionPoint) void
        refresh() void
        getRegisteredExtensions(extensionPoint) ExtensionInfo[]
        instantiate(handle, hostData?) Extension
    }

    class MarketplacePluginManager {
        <<interface>>
        search(query) AsyncIterable~VersionedPluginDescriptor~
        install(descriptor, options?) void
        uninstall(pluginId) void
        checkForUpdates(remote?) AsyncIterable~UpdateInfo~
    }

    class DefaultPluginManager {
        constructor(repos, extensionPointRegistry?, extensionRegistry?)
    }

    class DefaultMarketplacePluginManager {
        <<abstract>>
        constructor(remotes[], local, pluginManager?)
        checkForUpdates(remote?) AsyncIterable~UpdateInfo~
    }

    class NpmPluginManager {
        constructor(remotes[], local, opts?)
        install: shells out to installCommand (default "bun add", falling back to "npm install" if bun is not on PATH)
        install with provenancePolicy: verifies the npm provenance attestation first
        uninstall: shells out to the matching remove command (e.g. "bun remove" / "npm uninstall")
    }

    class HttpPluginManager {
        constructor(remotes[], local)
        install: stores the bundle in an InstallTarget (LocalFolderPluginRepository or IndexedDbPluginRepository)
        uninstall: removes bundle and manifest entry
    }

    PluginManager <|.. DefaultPluginManager
    PluginManager <|-- MarketplacePluginManager
    MarketplacePluginManager <|.. DefaultMarketplacePluginManager
    DefaultMarketplacePluginManager <|-- NpmPluginManager
    DefaultMarketplacePluginManager <|-- HttpPluginManager
    NpmPluginManager --> DefaultPluginManager : delegates PluginManager methods
    HttpPluginManager --> DefaultPluginManager : delegates PluginManager methods
```

## Registry API

[`DefaultPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/DefaultPluginManager.html) tracks extension points and registered extensions via the [`ExtensionPointRegistry`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/ExtensionPointRegistry.html) and [`ExtensionRegistry`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/ExtensionRegistry.html) interfaces. In-memory implementations are used by default and alternatives can be supplied via the [`DefaultPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/DefaultPluginManager.html) constructor:

```mermaid
classDiagram
    class ExtensionPointRegistry {
        <<interface>>
    }

    class ExtensionRegistry {
        <<interface>>
    }

    class InMemoryExtensionPointRegistry {
    }

    class InMemoryExtensionRegistry {
    }

    class DefaultPluginManager {
        constructor(repos, extensionPointRegistry?, extensionRegistry?)
    }

    ExtensionPointRegistry <|.. InMemoryExtensionPointRegistry
    ExtensionRegistry <|.. InMemoryExtensionRegistry
    DefaultPluginManager --> ExtensionPointRegistry
    DefaultPluginManager --> ExtensionRegistry
    DefaultPluginManager --> "1..*" PluginRepository
```

## Plugin Discovery and Instantiation Flow

The following sequence diagram shows the flow for using [`DefaultPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/DefaultPluginManager.html) directly with a [`UrlListPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/UrlListPluginRepository.html):

```mermaid
%%{init: { "sequence": { "mirrorActors":false }}}%%
sequenceDiagram
    participant HostApp
    participant Repo as UrlListPluginRepository
    participant Manager as DefaultPluginManager
    participant Plugin1

    HostApp->>Repo: new UrlListPluginRepository(urlsAndExtensionPoints)
    HostApp->>Manager: new DefaultPluginManager([repo])
    HostApp->>Manager: registerExtensions(EXTENSION_POINT)
    activate Manager
    Manager->>Repo: scanForExtensions(EXTENSION_POINT)
    Repo->>Plugin1: <<dynamic import>>
    Plugin1-->>Repo: Plugin
    Repo-->>Manager: ExtensionEntry[]
    deactivate Manager
    HostApp->>Manager: getRegisteredExtensions(EXTENSION_POINT)
    Manager-->>HostApp: ExtensionInfo[]
    HostApp->>Manager: instantiate(extensionHandle)
    activate Manager
    Manager->>Repo: getExtensionDescriptorFromExtensionEntry(entry)
    Repo-->>Manager: ExtensionDescriptor
    Manager->>Manager: factory.create()
    Manager-->>HostApp: Extension instance
    deactivate Manager
```

## Refreshing After an Install

`refresh()` scans again for every Extension Point already registered with `registerExtensions()` and registers only Extensions whose handle (`<repositoryIndex>:<pluginId>:<extensionId>`) is not yet known. A host calls it after installing a plugin so the new plugin's Extensions can be used without restarting the process. Extensions found again keep their handle and are skipped, so refreshing when nothing has changed registers nothing.

Refresh only adds. An upgraded plugin keeps running its old module, because the runtime caches `import()` by URL and a query string does not bypass that cache for `file://` URLs in Bun. A removed plugin's Extensions stay registered. Both changes apply when the host process restarts.

## Marketplace Plugin Discovery, Installation and Instantiation Flow

The following sequence diagram shows the flow for using [`NpmPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/NpmPluginManager.html) to search, install, and instantiate plugins from the npm marketplace:

```mermaid
%%{init: { "sequence": { "mirrorActors":false }}}%%
sequenceDiagram
    participant HostApp
    participant NPMRepo as NpmjsPluginRepository
    participant Manager as NpmPluginManager
    participant LocalRepo as NpmPluginRepository

    HostApp->>Manager: new NpmPluginManager([npmjsRepo], localRepo)
    HostApp->>Manager: search({ text: "my-plugin" })
    activate Manager
    Manager->>NPMRepo: search({ text: "my-plugin" })
    NPMRepo-->>Manager: VersionedPluginDescriptor[]
    Manager-->>HostApp: VersionedPluginDescriptor[]
    deactivate Manager
    HostApp->>Manager: install(descriptor, { includeDependencies: true })
    activate Manager
    Manager->>Manager: bun add <package>
    deactivate Manager
    HostApp->>Manager: registerExtensions(EXTENSION_POINT)
    Note over HostApp,Manager: if EXTENSION_POINT was already registered, call refresh() instead
    activate Manager
    Manager->>LocalRepo: scanForExtensions(EXTENSION_POINT)
    LocalRepo-->>Manager: ExtensionEntry[]
    deactivate Manager
    HostApp->>Manager: getRegisteredExtensions(EXTENSION_POINT)
    Manager-->>HostApp: ExtensionInfo[]
    HostApp->>Manager: instantiate(extensionHandle)
    activate Manager
    Manager->>LocalRepo: getExtensionDescriptorFromExtensionEntry(entry)
    LocalRepo-->>Manager: ExtensionDescriptor
    Manager->>Manager: factory.create()
    Manager-->>HostApp: Extension instance
    deactivate Manager
```

## Plugin Provenance

A host can require that every plugin it fetches was built from a source repository and GitHub Actions workflow it trusts. It sets a [`ProvenancePolicy`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/ProvenancePolicy.html) on [`HttpManifestPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpManifestPluginRepository.html) or [`NpmPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/NpmPluginManager.html), and a plugin whose Sigstore attestation doesn't verify against the policy is refused with a [`ProvenanceError`](https://flowscripter.github.io/dynamic-plugin-framework/classes/ProvenanceError.html) before it is imported or installed. With no policy set nothing is verified and no attestation is fetched.

### The Policy

```typescript
import {
  HttpManifestPluginRepository,
  NpmPluginManager,
  NpmPluginRepository,
  NpmjsPluginRepository,
  type ProvenancePolicy,
} from "@flowscripter/dynamic-plugin-framework";

const provenancePolicy: ProvenancePolicy = {
  allowedIdentities: [
    {
      repository: "my-org/my-plugin",
      workflow: ".github/workflows/release.yml",
    },
    { repository: "my-org/other-plugin" },
  ],
};

const manifestRepository = new HttpManifestPluginRepository({
  manifestUrl: "https://example.com/plugins/manifest.json",
  name: "plugins",
  cacheFolder: "/path/to/cache",
  provenancePolicy,
});

const npmManager = new NpmPluginManager(
  [new NpmjsPluginRepository(/* ... */)],
  new NpmPluginRepository(/* ... */),
  { provenancePolicy },
);
```

- `allowedIdentities` lists the signers a plugin may come from. `repository` is the source repository as `owner/name`. `workflow` is optional; when set, the attestation must also have been made by that workflow file in the repository (any branch or tag). Without it any workflow in the repository is allowed.
- Only attestations signed through GitHub Actions OIDC are accepted.
- Verification uses the Sigstore public-good trusted root bundled with the framework, so it needs no network access beyond fetching the attestation and works in a `bun build --compile` host. `trustedRoot` replaces the bundled root with a parsed `trusted_root.json` when the bundled one is out of date or a different Sigstore instance is needed.
- A refused plugin's error has a `reason`: `digest-mismatch`, `identity-not-allowed`, `missing-attestation`, `fetch-failure`, `signature-failure` or `unsupported-runtime`. Its message names the plugin.

### Manifest Plugins

A manifest entry for [`HttpManifestPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpManifestPluginRepository.html) has two optional provenance fields:

```json
[
  {
    "bundleUrl": "https://example.com/plugins/my-plugin.js",
    "sha256": "4f3c...",
    "attestationUrl": "https://example.com/plugins/my-plugin.js.sigstore.json",
    "name": "my-plugin",
    "version": "1.2.0",
    "extensionPoints": ["my-extension-point"]
  }
]
```

- `attestationUrl` is the URL of the attestation covering the bundle: a single Sigstore bundle, or a document with an `attestations` array of `{ "bundle": ... }` (the format of the GitHub attestations API and the npm registry). It is required when the host sets a policy.
- `sha256` is the bundle's sha256 in hex. When present the downloaded bundle must match it as well as the attested digest.
- A host with no policy ignores both fields, so a manifest that has them still loads there, and an old manifest without them loads as before.
- Each of the entry's [`assets`](#plugin-assets) must also be a subject of the attestation: its sha256 or sha512 must match a subject digest, checked the same way as the bundle's. The release workflow therefore attests the assets with the bundle (see [Publishing an Attested Plugin Bundle](#publishing-an-attested-plugin-bundle)).

With a policy set the repository downloads the bundle, checks its digest against `sha256` and the attestation subject, verifies the attestation signature and signer, and only then writes the bundle to the cache folder and imports it. The verified sha256 is written beside the cached bundle as `<bundle>.sha256`. Before each later import the cached file is hashed and compared with it, so a file changed on disk is refused without fetching the attestation again. Assets are checked the same way before the bundle is imported, each with its own `<asset>.sha256` record.

A refused plugin is handled like an invalid plugin: scanning skips it with a `console.warn` naming the plugin and the reason, and the host's other plugins still load. Instantiating it rejects with the [`ProvenanceError`](https://flowscripter.github.io/dynamic-plugin-framework/classes/ProvenanceError.html).

Plugins installed with [`HttpPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/HttpPluginManager.html) into a [`LocalFolderPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/LocalFolderPluginRepository.html) or [`IndexedDbPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/IndexedDbPluginRepository.html) are not verified, and nor are plugins in a [`UrlListPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/UrlListPluginRepository.html). Local folders stay trusted as they are.

### npm Plugins

With a policy set, [`NpmPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/NpmPluginManager.html) checks a plugin before it installs it:

1. It reads the exact version's `dist.integrity` from the registry and its npm provenance attestation (the `https://slsa.dev/provenance/v1` entry from `<registry>/-/npm/v1/attestations/<name>@<version>`).
2. It verifies the attestation against the sha512 of `dist.integrity` and the policy. A version without provenance, or with provenance from an identity the policy doesn't allow, is refused and the install command never runs, so no install scripts run either.
3. It installs that exact version, then compares the integrity recorded in `bun.lock` or `package-lock.json` with the verified one. On a mismatch the package is removed and the install is refused.
4. It records the verified version and integrity in `plugin-provenance.json` beside `node_modules`.

The manager sets the policy on its local [`NpmPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/NpmPluginRepository.html), which then loads only plugins whose installed version and integrity match the record, without fetching anything. Packages installed some other way are refused.

### Browser Hosts

Provenance verification needs Bun. In a browser, a repository with a policy set fails closed: each plugin is refused with reason `unsupported-runtime` before any import, rather than loaded unchecked. A browser host that doesn't set a policy is unaffected.

### Publishing an Attested Plugin Bundle

A plugin author attests the bundle in the GitHub Actions workflow that builds it, with [`actions/attest`](https://github.com/actions/attest) (or [`actions/attest-build-provenance`](https://github.com/actions/attest-build-provenance), now a wrapper around it), which makes a SLSA build provenance attestation by default. The author then publishes the attestation beside the bundle:

```yaml
permissions:
  contents: write
  id-token: write
  attestations: write

steps:
  # ... build dist/my-plugin.js ...
  - uses: actions/attest@v4
    id: attest
    with:
      subject-path: dist/my-plugin.js
  - run: cp "${{ steps.attest.outputs.bundle-path }}" dist/my-plugin.js.sigstore.json
  # ... publish dist/my-plugin.js and dist/my-plugin.js.sigstore.json, e.g. as release assets ...
```

A plugin with [`assets`](#plugin-assets) attests them in the same step, so each one is a subject of the same attestation, for example `subject-path: dist/my-plugin.js,dist/my-plugin-4swqeqke.wasm` (one path per line or comma-separated).

The manifest entry's `attestationUrl` is the URL the `.sigstore.json` file is served from, and `sha256` is the bundle's sha256 (`sha256sum dist/my-plugin.js`). The action's `attestation-url` output is a web page, not the attestation, so it can't be used as `attestationUrl`.

The repository must be public: attestations from private repositories are signed by GitHub's private Sigstore instance, which the bundled trusted root doesn't trust.

### Publishing an npm Plugin with Provenance

A plugin published to npm needs a provenance attestation, which npm creates when the package is published from a GitHub Actions workflow with `npm publish --provenance`:

```yaml
permissions:
  contents: read
  id-token: write

steps:
  # ... build ...
  - run: npm publish --provenance --access public
```

The registry stores the attestation with the version, and the host's policy then lists the plugin's repository (and optionally the workflow file) as an allowed identity.
