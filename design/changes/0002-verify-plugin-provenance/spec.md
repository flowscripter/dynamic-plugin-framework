# Verify Plugin Provenance Before Import

Refs flowscripter/dynamic-plugin-framework#172

## Problem

Plugins are JavaScript modules that a host loads with `import()`, so they run with the host's full privileges. Today a host can't tell where a plugin bundle came from or whether it was changed after it was built:

- `HttpManifestPluginRepository` downloads `bundleUrl` into its cache folder and imports it. The manifest entry carries no digest and no attestation.
- `NpmjsPluginRepository` and `NpmPluginManager` install a package version with `bun add` or `npm install` and load it from `node_modules`. npm provenance attestations exist for packages published with provenance, but nothing checks them.

Before third parties publish plugins, a host should be able to require that every plugin it loads was built from a source repository and workflow it trusts, and refuse anything else before `import()`.

## Acceptance Criteria

1. A host can set a provenance policy that lists the allowed signer identities: a source repository (`owner/name`) and, optionally, the workflow file in it. With a policy set, a manifest plugin whose downloaded bundle matches the manifest `sha256` and the subject digest of a Sigstore bundle signed by an allowed identity loads.
2. With a policy set, a manifest plugin is refused before `import()`, with an error naming the plugin and the reason, when any of these holds: the bundle's sha256 differs from the attested digest; the signer identity isn't allowed by the policy; the manifest entry has no attestation URL, or the attestation can't be fetched or doesn't verify against the Sigstore trust root.
3. With a policy set, an npm plugin version with an npm provenance attestation from an allowed identity, whose subject matches the package tarball, installs and loads. A version without provenance, or with provenance from an identity the policy doesn't allow, is refused before it is installed.
4. With no policy set, behaviour is unchanged: existing manifests (without the new fields) and npm plugins load exactly as before, and no attestation is fetched.
5. The new manifest entry fields (`sha256` and the attestation URL) are optional, and a manifest that has them loads under a host with no policy.
6. (proposed) A refused plugin shows up the same way an invalid plugin does today: `isValidPlugin: false` with an error, so the host's other plugins still load and `registerExtensions` doesn't throw.
7. (proposed) A bundle already in the cache folder is checked against its verified sha256 before each `import()`, so a cached file changed on disk is refused, but the attestation isn't fetched and verified again.
8. (proposed) Verification runs under Bun, including in a `bun build --compile` host, and works without network access to Sigstore services beyond fetching the attestation itself.
9. (proposed) The README documents the policy, the manifest fields and how a plugin author publishes an attestation for a bundle (`actions/attest-build-provenance`) or an npm package (`npm publish --provenance`).

## Non-goals

- Verifying plugins from `LocalFolderPluginRepository` or `UrlListPluginRepository` that weren't installed through a verified path. Local folders stay trusted as they are now.
- Attesting flowscripter's own release assets and bundles: flowscripter/.github#206 does that.
- Verifying native libraries that plugins load: flowscripter/bun-ffi-loader#33 does that.
- Publishing user-facing docs on verifying releases: flowscripter/.github#208.
- Signing or verifying anything in the browser (see open question 4).
- Revocation, transparency-log monitoring or key rotation beyond what the Sigstore trust root provides.

## Affected Repos

- **flowscripter/dynamic-plugin-framework** (home): the policy type, the manifest fields, verification in `HttpManifestPluginRepository` and `PluginLoader` before `import()`, provenance checks in the npm install path (`NpmPluginManager` with `NpmjsPluginRepository`), the cached-digest check, tests and README (all criteria).
- **Its dependents** in the repo graph (`dynamic-cli-framework`, `dynamic-cli-framework-api`, `plugin-api`, `runtime`, `pluggable-io-framework`, the `io-plugin-*` repos, `example-*`, `flowscripter-io-cli`): the change is additive and off by default, so they need only the usual cascade bump. A host that wants the check, such as `cli`, turns it on in its own issue.
- **flowscripter/plugin-api** and **flowscripter/runtime**: only if the policy type has to be visible to plugin authors or runtime users; open question 1 recommends it isn't.
- **flowscripter/example-plugin**: optional, as the first plugin published with an attested bundle (open question 3).

## Open Questions

1. **Where does the policy type live?** Recommended: in `dynamic-plugin-framework`, exported from the host entry point (`index.ts`) only, and passed to the repositories and `NpmPluginManager` as a constructor option. Only hosts set a policy, and the repositories that enforce it live here. `plugin-api` and `runtime` re-export nothing until a host built on them needs it.
2. **Which verifier, and how is the trust root obtained?** Recommended: the `sigstore` npm package (sigstore-js), if it verifies under Bun and in a compiled binary, with the public-good `trusted_root.json` bundled at build time and replaceable through the policy, so verification needs no TUF fetch. This is the same choice flowscripter/bun-ffi-loader#33 has to make, so both use one approach; if sigstore-js doesn't work under Bun, the plan says so and proposes the alternative before code is written.
3. **Does this wait for flowscripter/.github#206?** Recommended: no. The tests use checked-in Sigstore bundles and trust root of a real attested artifact, so the verifier and policy can be built and released now. Flowscripter's own plugins can be verified once #206 attests them; `example-plugin` publishing an attested bundle is a follow-up issue, not part of this change.
4. **What happens in a browser host when a policy is set?** Recommended: fail closed. The repositories refuse to load and say that provenance verification isn't supported in the browser yet, rather than skipping the check. Browser verification is a separate issue if needed.
5. **When are npm plugins checked?** Recommended: before install, against the registry's attestation for the exact version and its `dist.integrity`, and the verified integrity is recorded, so a later load from `node_modules` compares against the installed package's integrity without fetching again. Checking only at load would let an unverified package run its install scripts first when the install command is `npm install`.
