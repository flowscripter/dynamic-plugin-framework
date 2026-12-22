/**
 * A signer identity allowed by a {@link ProvenancePolicy}.
 */
export interface AllowedIdentity {
  /**
   * The source repository the artifact was built from, as `owner/name`.
   */
  repository: string;

  /**
   * Optional path of the workflow file in {@link AllowedIdentity.repository} that built the
   * artifact, e.g. `.github/workflows/release.yml`. If omitted any workflow in the repository
   * is allowed.
   */
  workflow?: string;
}

/**
 * Provenance policy a host sets on a plugin repository. With a policy set, a plugin is only
 * loaded if its bundle is covered by a Sigstore attestation signed by one of
 * {@link ProvenancePolicy.allowedIdentities}.
 */
export default interface ProvenancePolicy {
  /**
   * The signer identities allowed to have built a plugin. A plugin signed by any other identity
   * is refused.
   */
  allowedIdentities: AllowedIdentity[];

  /**
   * Optional parsed Sigstore `trusted_root.json` which replaces the Sigstore public-good trusted
   * root bundled with the framework.
   */
  trustedRoot?: unknown;
}
