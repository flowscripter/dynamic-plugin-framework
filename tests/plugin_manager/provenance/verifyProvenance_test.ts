import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ProvenanceError from "../../../src/plugin_manager/provenance/ProvenanceError.ts";
import {
  digestArtifact,
  verifyBundle,
} from "../../../src/plugin_manager/provenance/verifyProvenance.ts";
import bundledTrustedRoot from "../../../src/plugin_manager/provenance/trusted_root.json" with { type: "json" };

// sigstore@5.0.3 from the npm registry and its SLSA provenance attestation, built by
// https://github.com/sigstore/sigstore-js/.github/workflows/release.yml
const FIXTURES = path.resolve(import.meta.dir, "../../fixtures/provenance");
const REPOSITORY = "sigstore/sigstore-js";
const WORKFLOW = ".github/workflows/release.yml";

let artifact: Uint8Array;
let bundle: Record<string, unknown>;

function expectRefused(
  fn: () => unknown,
  reason: ProvenanceError["reason"],
): ProvenanceError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ProvenanceError);
  expect((caught as ProvenanceError).reason).toEqual(reason);
  return caught as ProvenanceError;
}

beforeAll(async () => {
  artifact = await Bun.file(path.join(FIXTURES, "sigstore-5.0.3.tgz")).bytes();
  bundle = await Bun.file(path.join(FIXTURES, "bundle.slsa.json")).json();
});

describe("verifyBundle", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof mock>;

  beforeEach(() => {
    fetchMock = mock(() => Promise.reject(new Error("network is not allowed")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("accepts a valid bundle from an allowed repository", () => {
    const identity = verifyBundle(bundle, digestArtifact(artifact), {
      allowedIdentities: [
        { repository: "other/repo" },
        { repository: REPOSITORY },
      ],
    });
    expect(identity).toEqual({ repository: REPOSITORY });
  });

  test("accepts a valid bundle from an allowed repository and workflow", () => {
    const identity = verifyBundle(
      bundle,
      { sha512: digestArtifact(artifact).sha512 },
      { allowedIdentities: [{ repository: REPOSITORY, workflow: WORKFLOW }] },
    );
    expect(identity).toEqual({ repository: REPOSITORY, workflow: WORKFLOW });
  });

  test("accepts a trusted root given by the policy", () => {
    verifyBundle(bundle, digestArtifact(artifact), {
      allowedIdentities: [{ repository: REPOSITORY }],
      trustedRoot: structuredClone(bundledTrustedRoot),
    });
  });

  test("refuses a workflow that isn't allowed", () => {
    const err = expectRefused(
      () =>
        verifyBundle(bundle, digestArtifact(artifact), {
          allowedIdentities: [
            { repository: REPOSITORY, workflow: ".github/workflows/other.yml" },
          ],
        }),
      "identity-not-allowed",
    );
    expect(err.message).toContain(
      `https://github.com/${REPOSITORY}/${WORKFLOW}@`,
    );
  });

  test("refuses a repository that isn't allowed", () => {
    expectRefused(
      () =>
        verifyBundle(bundle, digestArtifact(artifact), {
          allowedIdentities: [{ repository: "sigstore/sigstore-go" }],
        }),
      "identity-not-allowed",
    );
  });

  test("refuses an artifact whose digest isn't the attested one", () => {
    const changed = new Uint8Array(artifact);
    changed[changed.length - 1] ^= 0xff;
    expectRefused(
      () =>
        verifyBundle(bundle, digestArtifact(changed), {
          allowedIdentities: [{ repository: REPOSITORY }],
        }),
      "digest-mismatch",
    );
  });

  test("refuses a bundle with a tampered signature", () => {
    const tampered = structuredClone(bundle) as {
      dsseEnvelope: { signatures: Array<{ sig: string }> };
    };
    const sig = Buffer.from(tampered.dsseEnvelope.signatures[0]!.sig, "base64");
    sig[sig.length - 1] ^= 0xff;
    tampered.dsseEnvelope.signatures[0]!.sig = sig.toString("base64");
    expectRefused(
      () =>
        verifyBundle(tampered, digestArtifact(artifact), {
          allowedIdentities: [{ repository: REPOSITORY }],
        }),
      "signature-failure",
    );
  });

  test("refuses a bundle with a tampered payload", () => {
    const tampered = structuredClone(bundle) as {
      dsseEnvelope: { payload: string };
    };
    const statement = JSON.parse(
      Buffer.from(tampered.dsseEnvelope.payload, "base64").toString(),
    );
    statement.subject[0].name = "pkg:npm/other@1.0.0";
    tampered.dsseEnvelope.payload = Buffer.from(
      JSON.stringify(statement),
    ).toString("base64");
    expectRefused(
      () =>
        verifyBundle(tampered, digestArtifact(artifact), {
          allowedIdentities: [{ repository: REPOSITORY }],
        }),
      "signature-failure",
    );
  });

  test("refuses a bundle signed under a trust root the policy doesn't include", () => {
    const root = structuredClone(bundledTrustedRoot) as {
      certificateAuthorities: unknown[];
    };
    root.certificateAuthorities = [];
    expectRefused(
      () =>
        verifyBundle(bundle, digestArtifact(artifact), {
          allowedIdentities: [{ repository: REPOSITORY }],
          trustedRoot: root,
        }),
      "signature-failure",
    );
  });

  test("refuses something that isn't a Sigstore bundle", () => {
    expectRefused(
      () =>
        verifyBundle({ foo: "bar" }, digestArtifact(artifact), {
          allowedIdentities: [{ repository: REPOSITORY }],
        }),
      "signature-failure",
    );
  });
});

describe("verifyBundle in a compiled binary", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "provenance-compile-test-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  test("verifies the fixture without network access", async () => {
    const host = path.join(tmpDir, "host.ts");
    const verifyModule = path.resolve(
      import.meta.dir,
      "../../../src/plugin_manager/provenance/verifyProvenance.ts",
    );
    await Bun.write(
      host,
      `import { digestArtifact, verifyBundle } from ${JSON.stringify(verifyModule)};
globalThis.fetch = (() => Promise.reject(new Error("network is not allowed"))) as typeof fetch;
const [artifactPath, bundlePath] = process.argv.slice(2);
const identity = verifyBundle(
  await Bun.file(bundlePath!).json(),
  digestArtifact(await Bun.file(artifactPath!).bytes()),
  { allowedIdentities: [{ repository: ${JSON.stringify(REPOSITORY)} }] },
);
console.log(JSON.stringify(identity));
`,
    );
    const binary = path.join(tmpDir, "host");
    const build = Bun.spawnSync(
      [process.execPath, "build", "--compile", host, "--outfile", binary],
      {
        stderr: "pipe",
      },
    );
    expect(build.stderr.toString()).not.toContain("error");
    expect(build.exitCode).toEqual(0);

    const run = Bun.spawnSync(
      [
        binary,
        path.join(FIXTURES, "sigstore-5.0.3.tgz"),
        path.join(FIXTURES, "bundle.slsa.json"),
      ],
      { stderr: "pipe", cwd: tmpDir },
    );
    expect(run.stderr.toString()).toEqual("");
    expect(run.exitCode).toEqual(0);
    expect(JSON.parse(run.stdout.toString())).toEqual({
      repository: REPOSITORY,
    });
  }, 60_000);
});
