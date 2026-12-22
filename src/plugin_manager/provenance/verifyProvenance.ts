import { createHash } from "node:crypto";
import { bundleFromJSON, isBundleWithDsseEnvelope } from "@sigstore/bundle";
import { ASN1Obj, X509Certificate } from "@sigstore/core";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import { toSignedEntity, toTrustMaterial, Verifier } from "@sigstore/verify";
import type { AllowedIdentity } from "./ProvenancePolicy.ts";
import type ProvenancePolicy from "./ProvenancePolicy.ts";
import ProvenanceError from "./ProvenanceError.ts";
import bundledTrustedRoot from "./trusted_root.json" with { type: "json" };

const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const OID_ISSUER_V2 = "1.3.6.1.4.1.57264.1.8";
const OID_SOURCE_REPOSITORY_URI = "1.3.6.1.4.1.57264.1.12";
const OID_BUILD_CONFIG_URI = "1.3.6.1.4.1.57264.1.18";

/**
 * Digest of the artifact an attestation must cover, as lowercase hex.
 */
export interface ArtifactDigest {
  sha256?: string;
  sha512?: string;
}

/**
 * Computes the sha256 and sha512 digests of an artifact.
 */
export function digestArtifact(data: Uint8Array): Required<ArtifactDigest> {
  return {
    sha256: createHash("sha256").update(data).digest("hex"),
    sha512: createHash("sha512").update(data).digest("hex"),
  };
}

const verifierCache = new WeakMap<object, Verifier>();
let bundledVerifier: Verifier | undefined;

function getVerifier(trustedRoot: unknown): Verifier {
  if (trustedRoot === undefined) {
    bundledVerifier ??= new Verifier(
      toTrustMaterial(TrustedRoot.fromJSON(bundledTrustedRoot)),
    );
    return bundledVerifier;
  }
  if (typeof trustedRoot !== "object" || trustedRoot === null) {
    throw new ProvenanceError(
      "signature-failure",
      "Provenance policy trustedRoot is not an object",
    );
  }
  let verifier = verifierCache.get(trustedRoot);
  if (verifier === undefined) {
    verifier = new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trustedRoot)));
    verifierCache.set(trustedRoot, verifier);
  }
  return verifier;
}

function certificateExtension(
  cert: X509Certificate,
  oid: string,
): string | undefined {
  const ext = cert.extension(oid);
  if (ext === undefined) {
    return undefined;
  }
  return ASN1Obj.parseBuffer(Buffer.from(ext.valueObj.value)).value.toString(
    "utf8",
  );
}

function subjectDigests(payload: Buffer): Array<Record<string, string>> {
  let statement: unknown;
  try {
    statement = JSON.parse(payload.toString("utf8"));
  } catch (err) {
    throw new ProvenanceError(
      "signature-failure",
      "Attestation payload is not JSON",
      {
        cause: err,
      },
    );
  }
  const subjects = (statement as { subject?: unknown }).subject;
  if (!Array.isArray(subjects)) {
    throw new ProvenanceError(
      "signature-failure",
      "Attestation payload has no subject",
    );
  }
  return subjects.map(
    (s) => ((s as { digest?: Record<string, string> }).digest ?? {}) as never,
  );
}

function digestMatches(
  subjects: Array<Record<string, string>>,
  digest: ArtifactDigest,
): boolean {
  return subjects.some(
    (s) =>
      (digest.sha256 !== undefined &&
        s["sha256"]?.toLowerCase() === digest.sha256) ||
      (digest.sha512 !== undefined &&
        s["sha512"]?.toLowerCase() === digest.sha512),
  );
}

function workflowPath(
  buildConfigUri: string,
  repository: string,
): string | undefined {
  const prefix = `https://github.com/${repository}/`;
  if (!buildConfigUri.toLowerCase().startsWith(prefix.toLowerCase())) {
    return undefined;
  }
  const rest = buildConfigUri.slice(prefix.length);
  const at = rest.indexOf("@");
  return at === -1 ? rest : rest.slice(0, at);
}

function matchIdentity(
  cert: X509Certificate,
  allowed: AllowedIdentity[],
): { identity: AllowedIdentity | undefined; description: string } {
  const issuer = certificateExtension(cert, OID_ISSUER_V2);
  const sourceRepositoryUri =
    certificateExtension(cert, OID_SOURCE_REPOSITORY_URI) ?? "";
  const buildConfigUri = certificateExtension(cert, OID_BUILD_CONFIG_URI) ?? "";
  const description = `repository ${sourceRepositoryUri || "unknown"}, workflow ${buildConfigUri || "unknown"}`;
  if (issuer !== GITHUB_ACTIONS_ISSUER) {
    return {
      identity: undefined,
      description: `issuer ${issuer ?? "unknown"}, ${description}`,
    };
  }
  const identity = allowed.find((candidate) => {
    if (
      sourceRepositoryUri.toLowerCase() !==
      `https://github.com/${candidate.repository}`.toLowerCase()
    ) {
      return false;
    }
    if (candidate.workflow === undefined) {
      return true;
    }
    return (
      workflowPath(buildConfigUri, candidate.repository) === candidate.workflow
    );
  });
  return { identity, description };
}

/**
 * Verifies that a Sigstore bundle covers an artifact and was signed by an identity allowed by a
 * provenance policy.
 *
 * The bundle is verified against the trusted root of the policy, or the bundled Sigstore
 * public-good trusted root, without fetching anything. The in-toto statement of the bundle must
 * have a subject whose digest equals `digest`, and the signing certificate must have been issued
 * to a GitHub Actions workflow whose source repository (and workflow file, if given) is listed in
 * {@link ProvenancePolicy.allowedIdentities}.
 *
 * @param bundle the parsed JSON of the Sigstore bundle.
 * @param digest the digest of the artifact the bundle must cover.
 * @param policy the policy to check the signer against.
 * @returns the matched identity.
 * @throws ProvenanceError naming the reason verification failed.
 */
export function verifyBundle(
  bundle: unknown,
  digest: ArtifactDigest,
  policy: ProvenancePolicy,
): AllowedIdentity {
  let parsed;
  try {
    parsed = bundleFromJSON(bundle);
  } catch (err) {
    throw new ProvenanceError(
      "signature-failure",
      "Attestation is not a valid Sigstore bundle",
      {
        cause: err,
      },
    );
  }
  if (!isBundleWithDsseEnvelope(parsed)) {
    throw new ProvenanceError(
      "signature-failure",
      "Attestation is not a DSSE in-toto Sigstore bundle",
    );
  }

  try {
    getVerifier(policy.trustedRoot).verify(toSignedEntity(parsed));
  } catch (err) {
    if (err instanceof ProvenanceError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new ProvenanceError(
      "signature-failure",
      `Attestation does not verify: ${message}`,
      {
        cause: err,
      },
    );
  }

  if (
    !digestMatches(subjectDigests(parsed.content.dsseEnvelope.payload), digest)
  ) {
    throw new ProvenanceError(
      "digest-mismatch",
      "Artifact digest does not match the subject digest of the attestation",
    );
  }

  const material = parsed.verificationMaterial.content;
  const rawCert =
    material.$case === "certificate"
      ? material.certificate.rawBytes
      : material.$case === "x509CertificateChain"
        ? material.x509CertificateChain.certificates[0]?.rawBytes
        : undefined;
  if (rawCert === undefined) {
    throw new ProvenanceError(
      "identity-not-allowed",
      "Attestation has no signing certificate",
    );
  }
  const { identity, description } = matchIdentity(
    X509Certificate.parse(Buffer.from(rawCert)),
    policy.allowedIdentities,
  );
  if (identity === undefined) {
    throw new ProvenanceError(
      "identity-not-allowed",
      `Attestation signer is not allowed by the provenance policy (${description})`,
    );
  }
  return identity;
}
