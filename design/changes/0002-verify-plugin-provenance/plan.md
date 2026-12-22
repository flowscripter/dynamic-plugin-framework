# Plan: Verify Plugin Provenance Before Import

Refs flowscripter/dynamic-plugin-framework#172. Spec: [spec.md](spec.md) (merged in #175).

Nick approved the spec without answering its five open questions, so this plan takes each recommended answer as accepted:

1. The policy type lives in `dynamic-plugin-framework`, exported from `index.ts` only, and is passed to the repositories and `NpmPluginManager` as a constructor option.
2. The verifier is the `sigstore` npm package (sigstore-js), with the public-good trusted root bundled at build time and replaceable through the policy.
3. The change doesn't wait for flowscripter/.github#206; tests use checked-in Sigstore bundles of real attested artifacts.
4. A browser host with a policy set fails closed.
5. npm plugins are checked before install, against the registry attestation for the exact version, and the verified integrity is recorded.

**sigstore-js under Bun (question 2):** checked while writing this plan. `sigstore` 5.0.3 imports under Bun 1.4.5, and `verify()` verified the npm provenance bundle of `sigstore` itself (signer `https://github.com/sigstore/sigstore-js/.github/workflows/release.yml@refs/heads/main`) both under `bun run` and from a `bun build --compile` binary. That run fetched the trust root over TUF; wp1 replaces that with the bundled root (criterion 8). No alternative verifier is needed.

## Work Packages

Release order: everything is in `dynamic-plugin-framework`; dependents only take the cascade bump.

### wp1: Provenance Policy, Verifier and Manifest Plugins

- **Repo:** flowscripter/dynamic-plugin-framework
- **Changes:**
  - New `src/plugin_manager/provenance/ProvenancePolicy.ts`: exported type `ProvenancePolicy` with `allowedIdentities: Array<{ repository: string; workflow?: string }>` (`owner/name`, and an optional workflow path such as `.github/workflows/release.yml`) and an optional `trustedRoot` (a parsed `trusted_root.json`) that replaces the bundled one.
  - New `src/plugin_manager/provenance/verifyProvenance.ts`: `verifyBundle(bundle, digest, policy)` wraps `sigstore`'s `verify()` with the trusted root from the policy or the bundled one, no TUF fetch (`tufMirrorURL` unused), checks the subject digest against the given sha256 or sha512, and matches the certificate's source repository and workflow (`https://github.com/<owner>/<name>/<workflow>@...`) against `allowedIdentities`. It returns the matched identity or throws a `ProvenanceError` (new, exported) whose message names the reason: digest mismatch, identity not allowed, missing attestation, fetch failure or signature failure.
  - New `src/plugin_manager/provenance/trusted_root.json`: the Sigstore public-good trusted root, imported with `with { type: "json" }` so it's embedded in a compiled host, plus a short README note on refreshing it.
  - `src/plugin_manager/plugin_repository/HttpManifestPluginRepository.ts`:
    - `RemoteManifestEntry` gains optional `sha256` and `attestationUrl` (criterion 5).
    - The constructor gains an optional `provenancePolicy`. With no policy nothing changes and no attestation is fetched (criterion 4).
    - With a policy, before the bundle is first imported: download the bundle, compute its sha256, compare it with the manifest `sha256`, fetch `attestationUrl` through the repository's fetch function, call `verifyBundle`, and only then write it to the cache folder and import it. Any failure refuses the plugin before `import()` (criteria 1 and 2).
    - The verified sha256 is recorded per cached file (in memory and in a `<bundle>.sha256` file beside it). Before each later `import()` the cached file is hashed and compared; a mismatch refuses it without fetching the attestation again (criterion 7).
    - A refused plugin is reported the way an invalid plugin is today: `isValidPlugin: false` with the `ProvenanceError` as its error, so other plugins load and `registerExtensions` doesn't throw (criterion 6).
  - `src/plugin_manager/util/PluginLoader.ts`: in the non-Bun branch, a repository with a policy set throws `ProvenanceError("provenance verification isn't supported in the browser")` before any import (question 4). The Bun branch is unchanged.
  - `index.ts`: export `ProvenancePolicy` (type) and `ProvenanceError`. Additions only.
  - `package.json`: add `sigstore` as a dependency.
- **Criteria:** 1, 2, 4, 5, 6, 7, 8 (manifest path).
- **Commit type:** `feat` (minor release).
- **Tests:**
  - `tests/plugin_manager/provenance/verifyProvenance_test.ts`, with fixtures checked in under `tests/fixtures/provenance/`: a real GitHub artifact attestation bundle and the artifact it covers (for example an `actions/attest-build-provenance` attestation from a public repo), and the trusted root. Cases: valid bundle and allowed identity; workflow mismatch; repository not allowed; digest mismatch; tampered signature; no network used (fetch stubbed to throw).
  - `HttpManifestPluginRepository_test.ts`: served manifest and bundle through the existing fetch stub. With a policy: matching bundle loads; each refusal reason in criterion 2 gives `isValidPlugin: false` and an error naming the plugin; the bundle file isn't imported (assert on a module side effect). Without a policy: an old manifest and one with the new fields both load and the attestation URL is never fetched. A cached file changed on disk is refused on the next load, and the attestation isn't fetched a second time.
  - A compiled-binary test: `bun build --compile` a small host that verifies the fixture bundle, run it with network blocked by a stub fetch, and assert success (criterion 8).
- **Blocked by:** none.

### wp2: npm Plugins Checked Before Install

- **Repo:** flowscripter/dynamic-plugin-framework
- **Changes:**
  - `src/plugin_manager/plugin_repository/NpmjsPluginRepository.ts`: a method `getProvenance(name, version)` that reads the version's `dist.integrity` from the registry document it already fetches and the attestations from `https://registry.npmjs.org/-/npm/v1/attestations/<name>@<version>` (the `https://slsa.dev/provenance/v1` entry).
  - `src/plugin_manager/NpmPluginManager.ts`: the constructor gains an optional `provenancePolicy`. With a policy, `install()` calls `getProvenance` and `verifyBundle` against the sha512 of `dist.integrity` before running `bun add` or `npm install`. No attestation, or one from an identity the policy doesn't allow, refuses the install with a `ProvenanceError` and nothing is installed (criterion 3, question 5). The verified integrity is recorded with the install, and a later load compares it with the installed package's `_integrity` / lockfile integrity, without fetching again.
  - With no policy, install and load are unchanged (criterion 4).
- **Criteria:** 3, 4, 6 (npm path).
- **Commit type:** `feat` (minor release).
- **Tests:** `NpmPluginManager_test.ts` with the registry and attestation endpoints stubbed by fixtures: the `sigstore` package's real provenance bundle and integrity for a version with provenance; a version document with no attestation; an attestation from a disallowed repository; an integrity mismatch. Assert the install command is never spawned on refusal (spawn stub records calls). Existing tests run unchanged without a policy.
- **Blocked by:** wp1, released (it uses `verifyBundle` and `ProvenancePolicy`). Both packages are in one repo, so "released" here means merged; wp2 branches from main after wp1 merges.

### wp3: README and ADR

- **Repo:** flowscripter/dynamic-plugin-framework
- **Changes:** `README.md` and `README/implementation-details.md`: a "Plugin Provenance" section covering the policy, the manifest fields, the browser behaviour, and how a plugin author publishes an attestation for a bundle (`actions/attest-build-provenance`, then the attestation URL in the manifest) or an npm package (`npm publish --provenance`). New `design/adr/0002-plugin-provenance.md` (0001 is taken by the browser local repository ADR in #178): sigstore-js, bundled trust root, fail-closed browser hosts, check before install. `.claude/CLAUDE.md`: the provenance module and its fixtures.
- **Criteria:** 9.
- **Commit type:** `docs` (patch release). It can be folded into wp2's PR if that PR stays small; the sub-issue says so.
- **Tests:** the api-doc-links gate on the README (it links `ProvenancePolicy` and `ProvenanceError`).
- **Blocked by:** wp2, merged.

## Cross-Repo Testing

None needed: all packages are in `dynamic-plugin-framework`, and dependents only take a version bump. Each package is tested in its own repo with the fixtures above.

## Cascade

After each release, the usual `chore: update dependencies` bump PRs from `check-bun-dependencies` in the dependents (`plugin-api`, `runtime`, `pluggable-io-framework`, `dynamic-cli-framework`, the `io-plugin-*` repos, `example-*`, `flowscripter-io-cli`, `cli` through its dependencies). `sigstore` is a new third-party dependency in their lockfiles, so those bump PRs aren't auto-approved; Nick approves them. No host turns a policy on in this change; `cli` doing so is its own issue.

## Distillation

- wp1: `.claude/CLAUDE.md` (provenance module, the bundled trusted root and how to refresh it).
- wp3: `README.md`, `README/implementation-details.md`, `design/adr/0002-plugin-provenance.md`.

## Risks

- The bundled trusted root goes stale when Sigstore rotates keys; a refresh is a code change and release. The policy's `trustedRoot` override covers urgent cases.
- `sigstore` adds about 44 packages to every dependent's lockfile, which makes the cascade bumps manual approvals.
- The npm attestations endpoint is undocumented as a stable API; if it changes, wp2's refusals fail closed (no plugin installs with a policy set) rather than open.
