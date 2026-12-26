import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import HttpManifestPluginRepository from "../../../src/plugin_manager/plugin_repository/HttpManifestPluginRepository.ts";
import ProvenanceError from "../../../src/plugin_manager/provenance/ProvenanceError.ts";
import type ProvenancePolicy from "../../../src/plugin_manager/provenance/ProvenancePolicy.ts";
import { ANSWER_WASM, wasmPluginSource } from "../../fixtures/WasmAsset.ts";

const MANIFEST_URL = "https://example.com/manifest.json";

let tmpDir: string;
const originalFetch = globalThis.fetch;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(tmpdir(), "http-repo-test-"));
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await rm(tmpDir, { recursive: true, force: true });
});

function makeManifest() {
  return [
    {
      bundleUrl: "https://example.com/plugin-a.js",
      extensionPoints: ["ep1", "ep2"],
      name: "plugin-a",
      version: "1.0.0",
      scope: "@myscope",
      pluginData: { key: "val" },
    },
    {
      bundleUrl: "https://example.com/plugin-b.js",
      extensionPoints: ["ep2"],
      name: "plugin-b",
      version: "2.0.0",
    },
  ];
}

function mockFetchWithManifest(manifest: unknown) {
  const fetchMock = mock(() =>
    Promise.resolve(
      new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe("HttpManifestPluginRepository Tests", () => {
  it("exposes name, description, author and url from constructor", () => {
    const repo = new HttpManifestPluginRepository({
      manifestUrl: MANIFEST_URL,
      name: "My Repo",
      description: "A test repo",
      author: "Alice",
      cacheFolder: tmpDir,
    });
    expect(repo.name).toEqual("My Repo");
    expect(repo.description).toEqual("A test repo");
    expect(repo.author).toEqual("Alice");
    expect(repo.url).toEqual(MANIFEST_URL);
  });

  describe("getPlugins()", () => {
    it("returns descriptors from fetched manifest", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      const results: {
        pluginId: string;
        name: string;
        version: string;
        scope?: string;
      }[] = [];
      for await (const d of repo.getPlugins()) {
        results.push(d);
      }

      expect(results.length).toEqual(2);
      expect(results[0].pluginId).toEqual("https://example.com/plugin-a.js");
      expect(results[0].name).toEqual("plugin-a");
      expect(results[0].version).toEqual("1.0.0");
      expect(results[0].scope).toEqual("@myscope");
      expect(results[1].pluginId).toEqual("https://example.com/plugin-b.js");
    });

    it("fetches manifest only once across multiple calls", async () => {
      const fetchMock = mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      for await (const _d of repo.getPlugins()) {
        // consume
      }
      for await (const _d of repo.getPlugins()) {
        // consume again
      }

      expect(fetchMock.mock.calls.length).toEqual(1);
    });
  });

  describe("getPlugin()", () => {
    it("returns the descriptor matching the bundleUrl", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      const result = await repo.getPlugin("https://example.com/plugin-a.js");
      expect(result).toBeDefined();
      expect(result!.name).toEqual("plugin-a");
      expect(result!.version).toEqual("1.0.0");
    });

    it("returns undefined when no entry matches", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      expect(
        await repo.getPlugin("https://example.com/nonexistent.js"),
      ).toBeUndefined();
    });
  });

  describe("search()", () => {
    it("returns all entries for empty query text", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      const results: unknown[] = [];
      for await (const d of repo.search({})) {
        results.push(d);
      }
      expect(results.length).toEqual(2);
    });

    it("returns matching entries for text matching name", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      const results: { name: string }[] = [];
      for await (const d of repo.search({ text: "plugin-a" })) {
        results.push(d);
      }
      expect(results.length).toEqual(1);
      expect(results[0].name).toEqual("plugin-a");
    });

    it("returns matching entries for text matching extensionPoints", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      const results: unknown[] = [];
      for await (const d of repo.search({ text: "ep2" })) {
        results.push(d);
      }
      expect(results.length).toEqual(2);
    });

    it("is case-insensitive", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      const results: unknown[] = [];
      for await (const d of repo.search({ text: "PLUGIN-A" })) {
        results.push(d);
      }
      expect(results.length).toEqual(1);
    });

    it("returns nothing when text does not match any entry", async () => {
      mockFetchWithManifest(makeManifest());
      const repo = new HttpManifestPluginRepository({
        manifestUrl: MANIFEST_URL,
        name: "Test",
        cacheFolder: tmpDir,
      });

      const results: unknown[] = [];
      for await (const d of repo.search({ text: "nonexistent-xyz" })) {
        results.push(d);
      }
      expect(results.length).toEqual(0);
    });
  });
});

describe("HttpManifestPluginRepository assets Tests", () => {
  let requests: string[];
  let files: Record<string, Uint8Array<ArrayBuffer> | string>;
  let server: ReturnType<typeof Bun.serve>;
  let base: string;

  beforeEach(() => {
    requests = [];
    files = {};
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const pathname = new URL(req.url).pathname;
        requests.push(pathname);
        const body = files[pathname];
        return body === undefined
          ? new Response("not found", { status: 404, statusText: "Not Found" })
          : new Response(body);
      },
    });
    base = `http://localhost:${server.port}`;
  });

  afterEach(async () => {
    await server.stop(true);
  });

  function repo() {
    return new HttpManifestPluginRepository({
      manifestUrl: `${base}/manifest.json`,
      name: "Test",
      cacheFolder: tmpDir,
    });
  }

  function serveWasmPlugin(assets: string[]) {
    files["/plugins/wasm.js"] = wasmPluginSource("./wasm/answer.wasm");
    files["/plugins/wasm/answer.wasm"] = ANSWER_WASM;
    files["/manifest.json"] = JSON.stringify([
      {
        bundleUrl: `${base}/plugins/wasm.js`,
        extensionPoints: ["ep1"],
        name: "wasm",
        version: "1.0.0",
        assets,
      },
    ]);
  }

  it("downloads a WASM asset beside the cached bundle and loads the plugin", async () => {
    serveWasmPlugin(["wasm/answer.wasm"]);
    const r = repo();

    const descriptor = await r.getPlugin(`${base}/plugins/wasm.js`);
    expect(descriptor?.assets).toEqual(["wasm/answer.wasm"]);

    const entries = [];
    for await (const entry of r.scanForExtensions("ep1")) {
      entries.push(entry);
    }
    expect(entries.length).toEqual(1);
    const extension = (await (
      await r.getExtensionDescriptorFromExtensionEntry(entries[0]!)
    ).factory.create()) as { answer: number };

    expect(extension.answer).toEqual(42);
    expect(
      await Bun.file(
        path.join(tmpDir, "Test", "plugins", "wasm", "answer.wasm"),
      ).bytes(),
    ).toEqual(ANSWER_WASM);
    expect(requests.filter((p) => p.endsWith(".wasm")).length).toEqual(1);
  });

  it("without assets the cached bundle can't load its WASM", async () => {
    serveWasmPlugin([]);
    const entries = [];
    for await (const entry of repo().scanForExtensions("ep1")) {
      entries.push(entry);
    }
    expect(entries).toEqual([]);
  });

  for (const invalid of [
    "../answer.wasm",
    "wasm/../../answer.wasm",
    "/answer.wasm",
    "https://example.com/answer.wasm",
    "%2e%2e/answer.wasm",
    "wasm\\answer.wasm",
    "./answer.wasm",
    "",
  ]) {
    it(`refuses the asset path ${JSON.stringify(invalid)}`, async () => {
      serveWasmPlugin([invalid]);
      const r = repo();

      const entries = [];
      for await (const entry of r.scanForExtensions("ep1")) {
        entries.push(entry);
      }

      expect(entries).toEqual([]);
      expect(requests).toEqual(["/manifest.json"]);
      await expect(
        r.getExtensionDescriptorFromExtensionEntry({
          pluginId: `${base}/plugins/wasm.js`,
          extensionId: "0",
          extensionPoint: "ep1",
        }),
      ).rejects.toThrow();
    });
  }
});

// sigstore@5.0.3 from the npm registry and its SLSA provenance attestation, built by
// https://github.com/sigstore/sigstore-js/.github/workflows/release.yml. The tarball stands in
// for an attested plugin bundle: verification passes, then import fails as it isn't a module.
const FIXTURES = path.resolve(import.meta.dir, "../../fixtures/provenance");
const POLICY: ProvenancePolicy = {
  allowedIdentities: [{ repository: "sigstore/sigstore-js" }],
};

describe("HttpManifestPluginRepository provenance Tests", () => {
  let attested: Uint8Array<ArrayBuffer>;
  let attestedSha256: string;
  let bundle: Record<string, unknown>;
  let requests: string[];
  let files: Record<string, Uint8Array<ArrayBuffer> | string>;
  let server: ReturnType<typeof Bun.serve>;
  let base: string;
  let warn: ReturnType<typeof spyOn>;

  function pluginSource(marker: string) {
    return `globalThis[${JSON.stringify(marker)}] = true;
export default { extensionDescriptors: [{ extensionPoint: "ep1", factory: { create: () => Promise.resolve({}) } }] };
`;
  }

  function sha256(data: Uint8Array | string) {
    return new Bun.CryptoHasher("sha256").update(data).digest("hex");
  }

  async function scan(repo: HttpManifestPluginRepository) {
    const entries = [];
    for await (const entry of repo.scanForExtensions("ep1")) {
      entries.push(entry);
    }
    return entries;
  }

  function warnings(): string[] {
    return warn.mock.calls.map((call: unknown[]) => String(call[0]));
  }

  beforeEach(async () => {
    attested = await Bun.file(
      path.join(FIXTURES, "sigstore-5.0.3.tgz"),
    ).bytes();
    attestedSha256 = sha256(attested);
    bundle = await Bun.file(path.join(FIXTURES, "bundle.slsa.json")).json();
    requests = [];
    files = {};
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const pathname = new URL(req.url).pathname;
        requests.push(pathname);
        const body = files[pathname];
        return body === undefined
          ? new Response("not found", { status: 404, statusText: "Not Found" })
          : new Response(body);
      },
    });
    base = `http://localhost:${server.port}`;
    warn = spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    warn.mockRestore();
    await server.stop(true);
  });

  function serveManifest(entries: unknown[]) {
    files["/manifest.json"] = JSON.stringify(entries);
  }

  function repo(provenancePolicy?: ProvenancePolicy) {
    return new HttpManifestPluginRepository({
      manifestUrl: `${base}/manifest.json`,
      name: "Test",
      cacheFolder: tmpDir,
      provenancePolicy,
    });
  }

  function entry(name: string, extra: Record<string, unknown> = {}) {
    return {
      bundleUrl: `${base}/${name}.js`,
      extensionPoints: ["ep1"],
      scope: "@test",
      name,
      version: "1.0.0",
      ...extra,
    };
  }

  it("with a policy verifies each asset against the attestation and records its sha256", async () => {
    files["/attested.js"] = attested;
    files["/assets/attested.tgz"] = attested;
    files["/attested.sigstore.json"] = JSON.stringify(bundle);
    serveManifest([
      entry("attested", {
        attestationUrl: `${base}/attested.sigstore.json`,
        assets: ["assets/attested.tgz"],
      }),
    ]);
    const asset = path.join(tmpDir, "Test", "assets", "attested.tgz");

    await scan(repo(POLICY));

    expect(warnings()).toEqual([]);
    expect((await Bun.file(`${asset}.sha256`).text()).trim()).toEqual(
      attestedSha256,
    );
    expect(
      requests.filter((r) => r === "/attested.sigstore.json").length,
    ).toEqual(1);
  });

  it("with a policy refuses a plugin whose asset is not a subject of the attestation", async () => {
    files["/marked.js"] = attested;
    files["/marked.wasm"] = ANSWER_WASM;
    files["/marked.sigstore.json"] = JSON.stringify(bundle);
    serveManifest([
      entry("marked", {
        attestationUrl: `${base}/marked.sigstore.json`,
        assets: ["marked.wasm"],
      }),
    ]);

    const entries = await scan(repo(POLICY));

    expect(entries).toEqual([]);
    expect(warnings()).toEqual([
      `Plugin @test/marked from ${base}/marked.js refused: asset marked.wasm digest is not a subject of the attestation`,
    ]);
    expect(
      await Bun.file(path.join(tmpDir, "Test", "marked.wasm")).exists(),
    ).toBeFalse();
    expect(
      await Bun.file(path.join(tmpDir, "Test", "marked.js")).exists(),
    ).toBeFalse();
  });

  it("with a policy refuses a cached asset changed on disk", async () => {
    files["/attested.js"] = attested;
    files["/attested.tgz"] = attested;
    files["/attested.sigstore.json"] = JSON.stringify(bundle);
    serveManifest([
      entry("attested", {
        attestationUrl: `${base}/attested.sigstore.json`,
        assets: ["attested.tgz"],
      }),
    ]);
    const r = repo(POLICY);
    await scan(r);
    expect(warnings()).toEqual([]);

    await Bun.write(path.join(tmpDir, "Test", "attested.tgz"), ANSWER_WASM);
    await scan(r);

    expect(warnings()).toEqual([
      `Plugin @test/attested from ${base}/attested.js refused: cached asset attested.tgz sha256 does not match the verified sha256`,
    ]);
  });

  it("without a policy loads old and new manifest entries and fetches no attestation", async () => {
    files["/old.js"] = pluginSource("provOld");
    files["/new.js"] = pluginSource("provNew");
    files["/new.sigstore.json"] = JSON.stringify(bundle);
    serveManifest([
      entry("old"),
      entry("new", {
        sha256: "0".repeat(64),
        attestationUrl: `${base}/new.sigstore.json`,
      }),
    ]);

    const entries = await scan(repo());

    expect(entries.map((e) => e.pluginId)).toEqual([
      `${base}/old.js`,
      `${base}/new.js`,
    ]);
    expect(requests).not.toContain("/new.sigstore.json");
  });

  it("with a policy verifies an attested bundle, records its sha256 and does not verify it again", async () => {
    files["/attested.js"] = attested;
    files["/attested.sigstore.json"] = JSON.stringify(bundle);
    serveManifest([
      entry("attested", {
        sha256: attestedSha256,
        attestationUrl: `${base}/attested.sigstore.json`,
      }),
    ]);
    const cached = path.join(tmpDir, "Test", "attested.js");

    await scan(repo(POLICY));

    expect(warnings()).toEqual([]);
    expect(await Bun.file(cached).exists()).toBeTrue();
    expect((await Bun.file(`${cached}.sha256`).text()).trim()).toEqual(
      attestedSha256,
    );

    const second = repo(POLICY);
    await scan(second);
    await scan(second);

    expect(warnings()).toEqual([]);
    expect(
      requests.filter((r) => r === "/attested.sigstore.json").length,
    ).toEqual(1);
  });

  it("accepts an attestations document where one of the bundles verifies", async () => {
    const other = structuredClone(bundle) as {
      dsseEnvelope: { signatures: Array<{ sig: string }> };
    };
    other.dsseEnvelope.signatures[0]!.sig =
      Buffer.from("not a signature").toString("base64");
    files["/attested.js"] = attested;
    files["/attested.json"] = JSON.stringify({
      attestations: [{ bundle: other }, { bundle }],
    });
    serveManifest([
      entry("attested", { attestationUrl: `${base}/attested.json` }),
    ]);

    await scan(repo(POLICY));

    expect(warnings()).toEqual([]);
    expect(
      await Bun.file(path.join(tmpDir, "Test", "attested.js.sha256")).exists(),
    ).toBeTrue();
  });

  it("refuses a cached bundle changed on disk without fetching the attestation again", async () => {
    files["/attested.js"] = attested;
    files["/attested.sigstore.json"] = JSON.stringify(bundle);
    serveManifest([
      entry("attested", { attestationUrl: `${base}/attested.sigstore.json` }),
    ]);
    const r = repo(POLICY);
    await scan(r);
    expect(warnings()).toEqual([]);

    await Bun.write(
      path.join(tmpDir, "Test", "attested.js"),
      pluginSource("provTampered"),
    );
    const entries = await scan(r);

    expect(entries).toEqual([]);
    expect(warnings()).toEqual([
      `Plugin @test/attested from ${base}/attested.js refused: cached bundle sha256 does not match the verified sha256`,
    ]);
    expect(
      requests.filter((p) => p === "/attested.sigstore.json").length,
    ).toEqual(1);
    expect(
      (globalThis as Record<string, unknown>)["provTampered"],
    ).toBeUndefined();

    let rejected: unknown;
    try {
      await r.getExtensionDescriptorFromExtensionEntry({
        pluginId: `${base}/attested.js`,
        extensionId: "0",
        extensionPoint: "ep1",
      });
    } catch (err) {
      rejected = err;
    }
    expect(rejected).toBeInstanceOf(ProvenanceError);
    expect((rejected as ProvenanceError).reason).toEqual("digest-mismatch");
  });

  const refusals: Array<{
    title: string;
    reason: ProvenanceError["reason"];
    message: string;
    setup: () => Record<string, unknown>;
    policy?: ProvenancePolicy;
  }> = [
    {
      title: "a bundle whose sha256 differs from the manifest sha256",
      reason: "digest-mismatch",
      message: "bundle sha256 does not match the manifest sha256",
      setup: () => ({
        sha256: "0".repeat(64),
        attestationUrl: `${base}/p.sigstore.json`,
      }),
    },
    {
      title: "a bundle whose sha256 differs from the attested digest",
      reason: "digest-mismatch",
      message:
        "Artifact digest does not match the subject digest of the attestation",
      setup: () => ({ attestationUrl: `${base}/p.sigstore.json` }),
    },
    {
      title: "a signer the policy doesn't allow",
      reason: "identity-not-allowed",
      message: "Attestation signer is not allowed by the provenance policy",
      setup: () => {
        files["/p.js"] = attested;
        return { attestationUrl: `${base}/p.sigstore.json` };
      },
      policy: {
        allowedIdentities: [{ repository: "flowscripter/example-plugin" }],
      },
    },
    {
      title: "an entry without an attestation URL",
      reason: "missing-attestation",
      message: "manifest entry has no attestationUrl",
      setup: () => ({}),
    },
    {
      title: "an attestation that can't be fetched",
      reason: "fetch-failure",
      message: `failed to fetch attestation from`,
      setup: () => ({ attestationUrl: `${base}/missing.sigstore.json` }),
    },
    {
      title: "an attestation that doesn't verify",
      reason: "signature-failure",
      message: "Attestation does not verify",
      setup: () => {
        const tampered = structuredClone(bundle) as {
          dsseEnvelope: { signatures: Array<{ sig: string }> };
        };
        const sig = Buffer.from(
          tampered.dsseEnvelope.signatures[0]!.sig,
          "base64",
        );
        sig[sig.length - 1] ^= 0xff;
        tampered.dsseEnvelope.signatures[0]!.sig = sig.toString("base64");
        files["/p.js"] = attested;
        files["/p.sigstore.json"] = JSON.stringify(tampered);
        return { attestationUrl: `${base}/p.sigstore.json` };
      },
    },
  ];

  for (const refusal of refusals) {
    it(`refuses ${refusal.title} before import`, async () => {
      const marker = `prov-${refusal.reason}-${refusals.indexOf(refusal)}`;
      files["/p.js"] = pluginSource(marker);
      files["/p.sigstore.json"] = JSON.stringify(bundle);
      const extra = refusal.setup();
      serveManifest([entry("p", extra)]);
      const r = repo(refusal.policy ?? POLICY);

      const entries = await scan(r);

      expect(entries).toEqual([]);
      expect(warnings().length).toEqual(1);
      expect(warnings()[0]).toStartWith(
        `Plugin @test/p from ${base}/p.js refused: ${refusal.message}`,
      );
      expect((globalThis as Record<string, unknown>)[marker]).toBeUndefined();
      expect(
        await Bun.file(path.join(tmpDir, "Test", "p.js")).exists(),
      ).toBeFalse();

      let rejected: unknown;
      try {
        await r.getExtensionDescriptorFromExtensionEntry({
          pluginId: `${base}/p.js`,
          extensionId: "0",
          extensionPoint: "ep1",
        });
      } catch (err) {
        rejected = err;
      }
      expect(rejected).toBeInstanceOf(ProvenanceError);
      expect((rejected as ProvenanceError).reason).toEqual(refusal.reason);
    });
  }
});
