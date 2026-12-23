import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import NpmPluginRepository, {
  PROVENANCE_RECORD_FILE,
} from "../../../src/plugin_manager/plugin_repository/NpmPluginRepository.ts";
import ProvenanceError from "../../../src/plugin_manager/provenance/ProvenanceError.ts";

const NAMESPACE = "mypluginframework";

let nodeModulesDir: string;

beforeEach(async () => {
  const base = await mkdtemp(path.join(tmpdir(), "npm-repo-test-"));
  nodeModulesDir = path.join(base, "node_modules");
  await mkdir(nodeModulesDir, { recursive: true });
});

afterEach(async () => {
  await rm(path.dirname(nodeModulesDir), { recursive: true, force: true });
});

async function writePackageJson(
  pkgName: string,
  contents: Record<string, unknown>,
): Promise<void> {
  const pkgDir = path.join(nodeModulesDir, pkgName);
  await mkdir(pkgDir, { recursive: true });
  await Bun.write(path.join(pkgDir, "package.json"), JSON.stringify(contents));
}

describe("NpmPluginRepository Tests", () => {
  describe("getPlugins()", () => {
    it("returns empty when nodeModulesPath does not exist", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: "/nonexistent/node_modules",
        packageJsonNamespace: NAMESPACE,
      });
      const results: unknown[] = [];
      for await (const d of repo.getPlugins()) {
        results.push(d);
      }
      expect(results.length).toEqual(0);
    });

    it("returns descriptors for packages that have the namespace key", async () => {
      await writePackageJson("my-plugin", {
        name: "my-plugin",
        version: "1.2.3",
        [NAMESPACE]: {
          extensionPoints: ["ep1", "ep2"],
          pluginData: { foo: "bar" },
        },
      });

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const results: {
        pluginId: string;
        name: string;
        version: string;
        extensionPoints: string[];
      }[] = [];
      for await (const d of repo.getPlugins()) {
        results.push(d);
      }

      expect(results.length).toEqual(1);
      expect(results[0].pluginId).toEqual("my-plugin");
      expect(results[0].name).toEqual("my-plugin");
      expect(results[0].version).toEqual("1.2.3");
      expect(results[0].extensionPoints).toEqual(["ep1", "ep2"]);
    });

    it("skips packages without the namespace key", async () => {
      await writePackageJson("not-a-plugin", {
        name: "not-a-plugin",
        version: "1.0.0",
      });

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const results: unknown[] = [];
      for await (const d of repo.getPlugins()) {
        results.push(d);
      }
      expect(results.length).toEqual(0);
    });

    it("skips packages where namespace key has no extensionPoints", async () => {
      await writePackageJson("incomplete-plugin", {
        name: "incomplete-plugin",
        version: "1.0.0",
        [NAMESPACE]: { pluginData: { x: "y" } },
      });

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const results: unknown[] = [];
      for await (const d of repo.getPlugins()) {
        results.push(d);
      }
      expect(results.length).toEqual(0);
    });

    it("handles scoped packages", async () => {
      await writePackageJson("@myscope/scoped-plugin", {
        name: "@myscope/scoped-plugin",
        version: "3.0.0",
        [NAMESPACE]: {
          extensionPoints: ["ep1"],
        },
      });

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const results: { pluginId: string; name: string; scope?: string }[] = [];
      for await (const d of repo.getPlugins()) {
        results.push(d);
      }

      expect(results.length).toEqual(1);
      expect(results[0].pluginId).toEqual("@myscope/scoped-plugin");
      expect(results[0].name).toEqual("scoped-plugin");
      expect(results[0].scope).toEqual("myscope");
    });

    it("mixes plain and scoped packages", async () => {
      await writePackageJson("plain-plugin", {
        name: "plain-plugin",
        version: "1.0.0",
        [NAMESPACE]: { extensionPoints: ["ep1"] },
      });
      await writePackageJson("@scope/scoped-plugin", {
        name: "@scope/scoped-plugin",
        version: "2.0.0",
        [NAMESPACE]: { extensionPoints: ["ep2"] },
      });

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const ids: string[] = [];
      for await (const d of repo.getPlugins()) {
        ids.push(d.pluginId);
      }

      expect(ids.sort()).toEqual(["@scope/scoped-plugin", "plain-plugin"]);
    });
  });

  describe("getPlugin()", () => {
    it("returns the descriptor for an installed plugin", async () => {
      await writePackageJson("my-plugin", {
        name: "my-plugin",
        version: "1.2.3",
        [NAMESPACE]: { extensionPoints: ["ep1"] },
      });

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const result = await repo.getPlugin("my-plugin");

      expect(result).toBeDefined();
      expect(result!.pluginId).toEqual("my-plugin");
      expect(result!.version).toEqual("1.2.3");
    });

    it("returns undefined for a plugin that is not installed", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      expect(await repo.getPlugin("missing-plugin")).toBeUndefined();
    });

    it("handles scoped packages", async () => {
      await writePackageJson("@myscope/scoped-plugin", {
        name: "@myscope/scoped-plugin",
        version: "3.0.0",
        [NAMESPACE]: { extensionPoints: ["ep1"] },
      });

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const result = await repo.getPlugin("@myscope/scoped-plugin");

      expect(result).toBeDefined();
      expect(result!.name).toEqual("scoped-plugin");
      expect(result!.scope).toEqual("myscope");
    });
  });

  describe("provenance policy", () => {
    const POLICY = { allowedIdentities: [{ repository: "owner/plugin" }] };
    const INTEGRITY = "sha512-verified";

    async function installPlugin(lockIntegrity: string): Promise<void> {
      await writePackageJson("my-plugin", {
        name: "my-plugin",
        version: "1.0.0",
        main: "index.js",
        [NAMESPACE]: { extensionPoints: ["ep1"] },
      });
      await Bun.write(
        path.join(nodeModulesDir, "my-plugin", "index.js"),
        `export default { extensionDescriptors: [{ extensionPoint: "ep1", factory: { create: () => Promise.resolve({}) } }] };\n`,
      );
      await Bun.write(
        path.join(path.dirname(nodeModulesDir), "bun.lock"),
        `{\n  "lockfileVersion": 1,\n  "packages": {\n    "my-plugin": ["my-plugin@1.0.0", "", {}, "${lockIntegrity}"],\n  },\n}\n`,
      );
    }

    async function scan(repo: NpmPluginRepository): Promise<string[]> {
      const ids: string[] = [];
      for await (const entry of repo.scanForExtensions("ep1")) {
        ids.push(entry.pluginId);
      }
      return ids;
    }

    function makeRepo(policy?: typeof POLICY): NpmPluginRepository {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      repo.setProvenancePolicy(policy);
      return repo;
    }

    it("loads a plugin whose installed integrity matches the recorded one", async () => {
      await installPlugin(INTEGRITY);
      const repo = makeRepo(POLICY);
      await repo.recordVerifiedIntegrity("my-plugin", "1.0.0", INTEGRITY);

      expect(await scan(repo)).toEqual(["my-plugin"]);
      const descriptor = await repo.getExtensionDescriptorFromExtensionEntry({
        pluginId: "my-plugin",
        extensionId: "0",
        extensionPoint: "ep1",
      });
      expect(descriptor.extensionPoint).toEqual("ep1");
    });

    it("refuses a plugin that was not installed with provenance verification", async () => {
      await installPlugin(INTEGRITY);
      const repo = makeRepo(POLICY);

      expect(await scan(repo)).toEqual([]);
      const error = await repo
        .getExtensionDescriptorFromExtensionEntry({
          pluginId: "my-plugin",
          extensionId: "0",
          extensionPoint: "ep1",
        })
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ProvenanceError);
      expect((error as ProvenanceError).reason).toEqual("missing-attestation");
      expect((error as ProvenanceError).message).toContain("my-plugin");
    });

    it("refuses a plugin whose installed integrity differs from the recorded one", async () => {
      await installPlugin("sha512-other");
      const repo = makeRepo(POLICY);
      await repo.recordVerifiedIntegrity("my-plugin", "1.0.0", INTEGRITY);

      expect(await scan(repo)).toEqual([]);
      const error = await repo
        .getExtensionDescriptorFromExtensionEntry({
          pluginId: "my-plugin",
          extensionId: "0",
          extensionPoint: "ep1",
        })
        .catch((err: unknown) => err);
      expect((error as ProvenanceError).reason).toEqual("digest-mismatch");
    });

    it("refuses a plugin whose installed version differs from the recorded one", async () => {
      await installPlugin(INTEGRITY);
      const repo = makeRepo(POLICY);
      await repo.recordVerifiedIntegrity("my-plugin", "0.9.0", INTEGRITY);

      expect(await scan(repo)).toEqual([]);
    });

    it("reads the integrity from package-lock.json", async () => {
      await installPlugin(INTEGRITY);
      await rm(path.join(path.dirname(nodeModulesDir), "bun.lock"));
      await Bun.write(
        path.join(path.dirname(nodeModulesDir), "package-lock.json"),
        JSON.stringify({
          packages: { "node_modules/my-plugin": { integrity: INTEGRITY } },
        }),
      );
      const repo = makeRepo(POLICY);
      await repo.recordVerifiedIntegrity("my-plugin", "1.0.0", INTEGRITY);

      expect(await scan(repo)).toEqual(["my-plugin"]);
    });

    it("loads without any record when no policy is set", async () => {
      await installPlugin(INTEGRITY);
      const repo = makeRepo(undefined);

      expect(await scan(repo)).toEqual(["my-plugin"]);
      expect(
        await Bun.file(
          path.join(path.dirname(nodeModulesDir), PROVENANCE_RECORD_FILE),
        ).exists(),
      ).toBe(false);
    });

    it("forgets a recorded integrity", async () => {
      await installPlugin(INTEGRITY);
      const repo = makeRepo(POLICY);
      await repo.recordVerifiedIntegrity("my-plugin", "1.0.0", INTEGRITY);
      await repo.forgetVerifiedIntegrity("my-plugin");

      expect(await scan(repo)).toEqual([]);
    });
  });
});
