# dynamic-plugin-framework

[![version](https://raw.githubusercontent.com/flowscripter/dynamic-plugin-framework/badges/version.svg)](https://github.com/flowscripter/dynamic-plugin-framework/releases)
[![build](https://github.com/flowscripter/dynamic-plugin-framework/actions/workflows/release-bun-library.yml/badge.svg?branch=main)](https://github.com/flowscripter/dynamic-plugin-framework/actions/workflows/release-bun-library.yml?query=branch%3Amain+is%3Asuccess)
[![coverage](https://raw.githubusercontent.com/flowscripter/dynamic-plugin-framework/badges/coverage.svg)](https://github.com/flowscripter/dynamic-plugin-framework/blob/badges/coverage.md)
[![docs](https://raw.githubusercontent.com/flowscripter/dynamic-plugin-framework/badges/docs.svg)](https://flowscripter.github.io/dynamic-plugin-framework/index.html)
[![license](https://raw.githubusercontent.com/flowscripter/dynamic-plugin-framework/badges/license.svg)](https://github.com/flowscripter/dynamic-plugin-framework/blob/main/LICENSE)

> Dynamic plugin framework for Bun based on Javascript Modules and import()
> function

## Overview

This project provides a framework for defining plugins which can be dynamically
discovered and imported into a running process.

#### Key Features

- Plugins published as bundled JS files or npm packages.
- Bundled plugins can carry assets such as a `.wasm`, fetched beside the bundle under Bun ([Plugin Assets](./README/implementation-details.md#plugin-assets))
- Host-supplied shared modules for fetched plugin bundles (single copy of a package across the plugin boundary, in-process only)
- Plugin versioning with scope, name, semver version and dependency declarations
- Searchable marketplace repositories backed by npmjs.com (or compatible registries) or a static HTTP manifest
- Local plugin repositories backed by a `node_modules` folder or a local install folder (Bun), or IndexedDB ([`IndexedDbPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/IndexedDbPluginRepository.html), browser)
- Plugin installer with dependency resolution, update checking and dependent-safety guards on uninstall
- Optional plugin provenance policy: fetched bundles and npm packages must carry a Sigstore attestation from an allowed GitHub repository and workflow, or they are refused before import or install ([Plugin Provenance](./README/implementation-details.md#plugin-provenance))
- Universal support for both Bun and browser runtimes
- Dynamic plugin import using
  [Javascript dynamic import](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/import)
- ES2015 module based
- Written in Typescript

## Usage Examples

The following example projects are available which support execution in both a
terminal and a browser:

- [Plugin](https://github.com/flowscripter/example-plugin)
- [Host Application](https://github.com/flowscripter/example-host-application)
- [Host Webapp](https://github.com/flowscripter/example-host-webapp)
- [Dynamic CLI Framework](https://github.com/flowscripter/dynamic-cli-framework)

## Further Details

- [Key Concepts](./README/key-concepts.md)
- [Implementation Details](./README/implementation-details.md)
- [Development](./README/development.md)
- [API Documentation](https://flowscripter.github.io/dynamic-plugin-framework/index.html)

## Design Records

- [Architecture decision records](design/adr/) for decisions specific to this repo
- [Change specs and plans](design/changes/) from the agentic development workflow

## License

MIT © Flowscripter
