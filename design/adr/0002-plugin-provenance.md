# 0002: Plugin Provenance Verified with Sigstore Before Import or Install

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

Plugins are JavaScript modules a host loads with `import()`, so they run with the
host's full privileges. Before third parties publish plugins, a host needs to be
able to require that a plugin was built from a source repository and workflow it
trusts, and refuse anything else before the plugin's code runs
(flowscripter/dynamic-plugin-framework#172). The check has to work under Bun,
including in a `bun build --compile` host, without depending on Sigstore
services at run time.

## Decision

- A host opts in with a `ProvenancePolicy` (allowed `owner/name` repositories,
  optionally a workflow file each) passed to `HttpManifestPluginRepository` or
  `NpmPluginManager`. The policy type lives in this package and is exported from
  the host entry point only. With no policy nothing changes and nothing is
  fetched.
- Attestations are Sigstore bundles signed through GitHub Actions OIDC, verified
  with sigstore-js. The framework uses `@sigstore/verify` and its sibling packages
  rather than the `sigstore` package, because `sigstore.verify()` always fetches
  its trust root through TUF.
- The Sigstore public-good `trusted_root.json` is bundled with the framework and
  embedded in compiled hosts. The policy's `trustedRoot` replaces it. Nothing
  but the attestation itself is fetched.
- Manifest plugins are verified after download and before the bundle is written
  to the cache folder or imported. The verified sha256 is recorded beside the
  cached file and checked before each later import.
- npm plugins are verified against the registry's provenance attestation for
  the exact version and its `dist.integrity` before the install command runs,
  because `npm install` runs install scripts. The installed integrity must then
  match, and is recorded so later loads are checked without fetching.
- A browser host with a policy set fails closed: plugins are refused with an
  `unsupported-runtime` `ProvenanceError` instead of being loaded unchecked.

## Consequences

- A host can require attested plugins without network access to Sigstore and
  without a TUF client, and a refused plugin never runs any code.
- The bundled trusted root goes stale when Sigstore rotates keys. Refreshing it
  is a code change and a release (see the Development docs); the policy's
  `trustedRoot` covers urgent cases.
- Only GitHub Actions signers are accepted, and only from public repositories
  unless the host supplies a trusted root for GitHub's private Sigstore instance.
- Plugin authors must publish an attestation: a Sigstore bundle beside each
  manifest bundle, or an npm package published with provenance.
- Browser hosts can't use a policy until browser verification is built.
- Plugins installed by `HttpPluginManager` into a local folder or IndexedDB, and
  plugins in a `UrlListPluginRepository`, are not verified.
- The `@sigstore/*` packages are a new dependency in every dependent's lockfile.
  They are imported lazily, so a host without a policy never evaluates them.
