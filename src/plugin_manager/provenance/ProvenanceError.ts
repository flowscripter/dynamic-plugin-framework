/**
 * Why provenance verification refused an artifact.
 */
export type ProvenanceErrorReason =
  | "digest-mismatch"
  | "identity-not-allowed"
  | "missing-attestation"
  | "fetch-failure"
  | "signature-failure"
  | "unsupported-runtime";

/**
 * Thrown when an artifact fails provenance verification against a
 * provenance policy.
 */
export default class ProvenanceError extends Error {
  public readonly reason: ProvenanceErrorReason;

  public constructor(
    reason: ProvenanceErrorReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ProvenanceError";
    this.reason = reason;
  }
}
