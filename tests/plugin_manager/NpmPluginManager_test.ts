import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import NpmPluginManager, {
  resolveForPlatform,
} from "../../src/plugin_manager/NpmPluginManager.ts";
import NpmPluginRepository from "../../src/plugin_manager/plugin_repository/NpmPluginRepository.ts";
import type SearchQuery from "../../src/api/plugin_repository/SearchQuery.ts";
import type VersionedPluginDescriptor from "../../src/api/plugin_repository/VersionedPluginDescriptor.ts";
import NpmjsPluginRepository from "../../src/plugin_manager/plugin_repository/NpmjsPluginRepository.ts";
import { PROVENANCE_RECORD_FILE } from "../../src/plugin_manager/plugin_repository/NpmPluginRepository.ts";
import ProvenanceError from "../../src/plugin_manager/provenance/ProvenanceError.ts";
import type ExtensionEntry from "../../src/api/plugin_repository/ExtensionEntry.ts";
import type ExtensionDescriptor from "../../src/api/plugin/ExtensionDescriptor.ts";
import type PluginManager from "../../src/api/plugin_manager/PluginManager.ts";
import type ExtensionInfo from "../../src/api/plugin_manager/ExtensionInfo.ts";
import type SpawnInterface from "../../src/api/spawn/SpawnInterface.ts";

const NAMESPACE = "mypluginframework";

function makeDescriptor(
  pluginId: string,
  version = "1.0.0",
  name?: string,
): VersionedPluginDescriptor {
  return {
    pluginId,
    extensionPoints: ["ep1"],
    scope: undefined,
    name: name ?? pluginId,
    version,
    dependencies: undefined,
  };
}

class MockRemote {
  public readonly receivedVersions: Array<string | undefined> = [];

  constructor(
    public readonly descriptors: VersionedPluginDescriptor[],
    public readonly url: string = "https://registry.example.com",
  ) {}

  async *search(
    _query: SearchQuery,
  ): AsyncIterable<Readonly<VersionedPluginDescriptor>> {
    yield* this.descriptors;
  }

  async *getPlugins(): AsyncIterable<Readonly<VersionedPluginDescriptor>> {
    yield* this.descriptors;
  }

  async getPlugin(
    pluginId: string,
    version?: string,
  ): Promise<Readonly<VersionedPluginDescriptor> | undefined> {
    this.receivedVersions.push(version);
    return this.descriptors.find(
      (d) => (d.scope ? `${d.scope}/${d.name}` : d.name) === pluginId,
    );
  }

  scanForExtensions(_ep: string): AsyncIterable<Readonly<ExtensionEntry>> {
    return (async function* () {})();
  }

  getExtensionDescriptorFromExtensionEntry(
    _e: ExtensionEntry,
  ): Promise<Readonly<ExtensionDescriptor>> {
    return Promise.reject(new Error("not supported"));
  }
}

class MockLocal {
  async *getPlugins(): AsyncIterable<Readonly<VersionedPluginDescriptor>> {}

  scanForExtensions(_ep: string): AsyncIterable<Readonly<ExtensionEntry>> {
    return (async function* () {})();
  }

  getExtensionDescriptorFromExtensionEntry(
    _e: ExtensionEntry,
  ): Promise<Readonly<ExtensionDescriptor>> {
    return Promise.reject(new Error("not supported"));
  }
}

let nodeModulesDir: string;

beforeEach(async () => {
  const base = await mkdtemp(path.join(tmpdir(), "npm-manager-test-"));
  nodeModulesDir = path.join(base, "node_modules");
  await mkdir(nodeModulesDir, { recursive: true });
});

afterEach(async () => {
  await rm(path.dirname(nodeModulesDir), { recursive: true, force: true });
});

describe("NpmPluginManager", () => {
  describe("search()", () => {
    it("yields descriptors from a single remote", async () => {
      const remote = new MockRemote([
        makeDescriptor("plugin-a"),
        makeDescriptor("plugin-b"),
      ]);
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      const results: VersionedPluginDescriptor[] = [];
      for await (const d of manager.search({ text: "plugin" })) {
        results.push(d as VersionedPluginDescriptor);
      }

      expect(results.length).toEqual(2);
      expect(results[0].pluginId).toEqual("plugin-a");
      expect(results[1].pluginId).toEqual("plugin-b");
    });

    it("yields descriptors from multiple remotes in order", async () => {
      const remote1 = new MockRemote([makeDescriptor("plugin-a")]);
      const remote2 = new MockRemote([
        makeDescriptor("plugin-b"),
        makeDescriptor("plugin-c"),
      ]);
      const manager = new NpmPluginManager(
        [remote1, remote2] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      const results: VersionedPluginDescriptor[] = [];
      for await (const d of manager.search({})) {
        results.push(d as VersionedPluginDescriptor);
      }

      expect(results.length).toEqual(3);
      expect(results[0].pluginId).toEqual("plugin-a");
      expect(results[1].pluginId).toEqual("plugin-b");
      expect(results[2].pluginId).toEqual("plugin-c");
    });
  });

  describe("install()", () => {
    it("throws when remotes array is empty", async () => {
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      await expect(manager.install(makeDescriptor("plugin-a"))).rejects.toThrow(
        "not found in any configured remote repository",
      );
    });

    it("appends name@version to the install command when a specific version is requested", async () => {
      const remote = new MockRemote([makeDescriptor("plugin-a", "3.0.0")]);
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        repo,
      );

      const calls: Array<{ command: ReadonlyArray<string>; cwd: string }> = [];
      const fakeSpawn: SpawnInterface = {
        spawn: (command, options) => {
          calls.push({ command, cwd: options.cwd });
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      };
      manager.setSpawn(fakeSpawn);

      await manager.install(makeDescriptor("plugin-a", "3.0.0"));

      expect(calls[0].command).toContain("plugin-a@3.0.0");
      expect(calls[0].command).not.toContain("plugin-a");
    });

    it("installs the bare pluginId when version is 'latest'", async () => {
      const remote = new MockRemote([makeDescriptor("plugin-a", "latest")]);
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        repo,
      );

      const calls: Array<{ command: ReadonlyArray<string>; cwd: string }> = [];
      const fakeSpawn: SpawnInterface = {
        spawn: (command, options) => {
          calls.push({ command, cwd: options.cwd });
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      };
      manager.setSpawn(fakeSpawn);

      await manager.install(makeDescriptor("plugin-a", "latest"));

      expect(calls[0].command).toContain("plugin-a");
      expect(calls[0].command).not.toContain("plugin-a@latest");
    });
  });

  describe("install() registry binding", () => {
    it("passes the registry of the remote the plugin was found in", async () => {
      const first = new MockRemote(
        [makeDescriptor("other")],
        "https://first.example.com",
      );
      const second = new MockRemote(
        [makeDescriptor("plugin-a")],
        "https://second.example.com",
      );
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [first, second] as unknown as NpmjsPluginRepository[],
        repo,
      );
      const calls: Array<ReadonlyArray<string>> = [];
      manager.setSpawn({
        spawn: (command) => {
          calls.push(command);
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      });

      await manager.install(makeDescriptor("plugin-a"));

      expect(calls[0]).toContain("--registry=https://second.example.com");
      expect(calls[0]).not.toContain("--registry=https://first.example.com");
    });

    it("passes the source registry when installing dependencies", async () => {
      const dep = makeDescriptor("dep-a");
      const plugin: VersionedPluginDescriptor = {
        ...makeDescriptor("plugin-a"),
        dependencies: [
          { scope: undefined, name: "dep-a", versionRange: "^1.0.0" },
        ],
      };
      const remote = new MockRemote([plugin, dep], "https://only.example.com");
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        repo,
      );
      const calls: Array<ReadonlyArray<string>> = [];
      manager.setSpawn({
        spawn: (command) => {
          calls.push(command);
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      });

      await manager.install(plugin, { includeDependencies: true });

      expect(calls.length).toBe(2);
      for (const call of calls) {
        expect(call).toContain("--registry=https://only.example.com");
      }
    });
  });

  describe("uninstall()", () => {
    it("throws when the remove command fails", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
      );

      // an unrecognised dependency specifier makes real `bun remove` exit non-zero
      // regardless of package.json/node_modules state.
      await expect(
        manager.uninstall("not a valid package name!!"),
      ).rejects.toThrow();
    });
  });

  describe("ancestor package.json regression (real bun spawn)", () => {
    it(
      "installs into the plugin repository's own directory, not an ancestor's, when an " +
        "ancestor package.json exists above it",
      async () => {
        // Without its own package.json, `bun add` walks UP the directory tree, finds the
        // ancestor's package.json, and installs there instead of into `cwd` - while still
        // exiting 0. Uses a real (non-mocked) spawn of the actual `bun` binary, and a local
        // file-path "package" instead of a registry package, so this stays network-free.
        const root = await mkdtemp(
          path.join(tmpdir(), "npm-manager-ancestor-test-"),
        );
        try {
          await Bun.write(
            path.join(root, "package.json"),
            JSON.stringify({ name: "ancestor", version: "1.0.0" }),
          );

          const fixturePkgDir = path.join(root, "fixture-pkg");
          await mkdir(fixturePkgDir, { recursive: true });
          await Bun.write(
            path.join(fixturePkgDir, "package.json"),
            JSON.stringify({
              name: "fixture-pkg",
              version: "1.0.0",
              main: "index.js",
            }),
          );
          await Bun.write(
            path.join(fixturePkgDir, "index.js"),
            "module.exports = 1;\n",
          );

          // Deliberately nested below `root` with no package.json of its own, and not
          // pre-created - installOne() must create it.
          const nodeModulesPath = path.join(
            root,
            "nested",
            "plugins",
            "node_modules",
          );

          const repo = new NpmPluginRepository({
            nodeModulesPath,
            packageJsonNamespace: NAMESPACE,
          });
          const descriptor = makeDescriptor(fixturePkgDir, "latest");
          const remote = new MockRemote([descriptor]);
          const manager = new NpmPluginManager(
            [remote] as unknown as NpmjsPluginRepository[],
            repo,
          );
          // no setSpawn(): exercises the real Bun.spawn("bun", "add", ...) path.

          await manager.install(descriptor);

          const installedAtTarget = await Bun.file(
            path.join(nodeModulesPath, "fixture-pkg", "package.json"),
          ).exists();
          expect(installedAtTarget).toBe(true);

          const installedAtAncestor = await Bun.file(
            path.join(root, "node_modules", "fixture-pkg", "package.json"),
          ).exists();
          expect(installedAtAncestor).toBe(false);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
      30000,
    );
  });

  describe("checkForUpdates()", () => {
    it("yields entries where remote has a higher version", async () => {
      const local = new MockRemote([
        makeDescriptor("my-plugin", "1.0.0", "my-plugin"),
      ]);
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "2.0.0", "my-plugin"),
      ]);

      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        local as unknown as NpmPluginRepository,
      );
      const updates: { availableVersion: string }[] = [];
      for await (const u of manager.checkForUpdates()) {
        updates.push(u);
      }

      expect(updates.length).toEqual(1);
      expect(updates[0].availableVersion).toEqual("2.0.0");
    });

    it("does not yield entries where local version is current", async () => {
      const local = new MockRemote([
        makeDescriptor("my-plugin", "2.0.0", "my-plugin"),
      ]);
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "2.0.0", "my-plugin"),
      ]);

      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        local as unknown as NpmPluginRepository,
      );
      const updates: unknown[] = [];
      for await (const u of manager.checkForUpdates()) {
        updates.push(u);
      }
      expect(updates.length).toEqual(0);
    });

    it("does not yield entries where local version is newer", async () => {
      const local = new MockRemote([
        makeDescriptor("my-plugin", "3.0.0", "my-plugin"),
      ]);
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "2.0.0", "my-plugin"),
      ]);

      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        local as unknown as NpmPluginRepository,
      );
      const updates: unknown[] = [];
      for await (const u of manager.checkForUpdates()) {
        updates.push(u);
      }
      expect(updates.length).toEqual(0);
    });

    it("skips plugins in local that are not in remote", async () => {
      const local = new MockRemote([
        makeDescriptor("local-only", "1.0.0", "local-only"),
      ]);
      const remote = new MockRemote([
        makeDescriptor("remote-only", "2.0.0", "remote-only"),
      ]);

      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        local as unknown as NpmPluginRepository,
      );
      const updates: unknown[] = [];
      for await (const u of manager.checkForUpdates()) {
        updates.push(u);
      }
      expect(updates.length).toEqual(0);
    });

    it("handles multiple plugins with mixed update states", async () => {
      const local = new MockRemote([
        makeDescriptor("plugin-a", "1.0.0", "plugin-a"),
        makeDescriptor("plugin-b", "2.0.0", "plugin-b"),
      ]);
      const remote = new MockRemote([
        makeDescriptor("plugin-a", "1.5.0", "plugin-a"),
        makeDescriptor("plugin-b", "1.9.9", "plugin-b"),
      ]);

      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        local as unknown as NpmPluginRepository,
      );
      const updates: { descriptor: Readonly<VersionedPluginDescriptor> }[] = [];
      for await (const u of manager.checkForUpdates()) {
        updates.push(u);
      }

      expect(updates.length).toEqual(1);
      expect(updates[0].descriptor.name).toEqual("plugin-a");
    });

    it("throws when no remotes configured and no explicit remote given", async () => {
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );
      expect(() => manager.checkForUpdates()).toThrow(
        "No remote repository configured",
      );
    });
  });

  describe("checkAvailable()", () => {
    it("returns true when the plugin is found on the first remote", async () => {
      const remote1 = new MockRemote([
        makeDescriptor("my-plugin", "1.0.0", "my-plugin"),
      ]);
      const remote2 = new MockRemote([]);
      const manager = new NpmPluginManager(
        [remote1, remote2] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(true);
    });

    it("returns true when the plugin is found on a later remote after an earlier miss", async () => {
      const remote1 = new MockRemote([]);
      const remote2 = new MockRemote([
        makeDescriptor("my-plugin", "1.0.0", "my-plugin"),
      ]);
      const manager = new NpmPluginManager(
        [remote1, remote2] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(true);
    });

    it("returns false when the plugin is not found on any remote", async () => {
      const remote1 = new MockRemote([makeDescriptor("other-plugin")]);
      const remote2 = new MockRemote([]);
      const manager = new NpmPluginManager(
        [remote1, remote2] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(false);
    });

    it("returns false when no remotes are configured", async () => {
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(false);
    });

    it("returns true when the requested version matches the remote's current version", async () => {
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "1.2.3", "my-plugin"),
      ]);
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin", "1.2.3")).toEqual(true);
    });

    it("returns false when the requested version does not match the remote's current version", async () => {
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "1.2.3", "my-plugin"),
      ]);
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin", "9.9.9")).toEqual(false);
    });

    it("passes the requested version through to the remote's getPlugin() for a targeted lookup", async () => {
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "1.2.3", "my-plugin"),
      ]);
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      await manager.checkAvailable("my-plugin", "1.2.3");

      expect(remote.receivedVersions).toEqual(["1.2.3"]);
    });
  });

  describe("registerExtensions() / getRegisteredExtensions()", () => {
    it("returns empty array for unregistered extension point after registerExtensions", async () => {
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      await manager.registerExtensions("ep1");
      const results = await manager.getRegisteredExtensions("ep1");
      expect(results.length).toEqual(0);
    });

    it("returns empty array for never-registered extension point", async () => {
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
      );

      const results = await manager.getRegisteredExtensions("ep-unknown");
      expect(results.length).toEqual(0);
    });
  });

  describe("pluginManager injection", () => {
    class MockPluginManager implements PluginManager {
      public registerExtensionsCalls: string[] = [];
      public refreshCalls = 0;
      public instantiateCalls: string[] = [];

      registerExtensions(extensionPoint: string): Promise<void> {
        this.registerExtensionsCalls.push(extensionPoint);
        return Promise.resolve();
      }

      refresh(): Promise<void> {
        this.refreshCalls++;
        return Promise.resolve();
      }

      getRegisteredExtensions(
        _extensionPoint: string,
      ): Promise<ReadonlyArray<ExtensionInfo>> {
        return Promise.resolve([
          { extensionHandle: "mock-handle", pluginData: undefined },
        ]);
      }

      instantiate(
        extensionHandle: string,
        _hostData?: Map<string, string>,
      ): Promise<unknown> {
        this.instantiateCalls.push(extensionHandle);
        return Promise.resolve("mock-instance");
      }
    }

    it("delegates to an injected PluginManager instead of DefaultPluginManager", async () => {
      const mockPluginManager = new MockPluginManager();
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        new MockLocal() as unknown as NpmPluginRepository,
        { pluginManager: mockPluginManager },
      );

      await manager.registerExtensions("ep1");
      expect(mockPluginManager.registerExtensionsCalls).toEqual(["ep1"]);

      await manager.refresh();
      expect(mockPluginManager.refreshCalls).toEqual(1);

      const results = await manager.getRegisteredExtensions("ep1");
      expect(results.length).toEqual(1);
      expect(results[0].extensionHandle).toEqual("mock-handle");

      const instance = await manager.instantiate("mock-handle");
      expect(instance).toEqual("mock-instance");
      expect(mockPluginManager.instantiateCalls).toEqual(["mock-handle"]);
    });
  });

  describe("install command resolution", () => {
    afterEach(() => {
      spyOn(Bun, "which").mockRestore();
    });

    function makeManager(installCommand?: string) {
      const remote = new MockRemote([makeDescriptor("plugin-a")]);
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [remote] as unknown as NpmjsPluginRepository[],
        repo,
        installCommand === undefined ? {} : { installCommand },
      );
      const calls: Array<ReadonlyArray<string>> = [];
      manager.setSpawn({
        spawn: (command) => {
          calls.push(command);
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      });
      return { manager, calls };
    }

    it("defaults to 'bun add' when bun is on PATH", async () => {
      spyOn(Bun, "which").mockImplementation((binary: string) =>
        binary === "bun" ? "/usr/bin/bun" : null,
      );
      const { manager, calls } = makeManager();

      await manager.install(makeDescriptor("plugin-a"));

      expect(calls[0]).toEqual([
        "bun",
        "add",
        "plugin-a@1.0.0",
        "--registry=https://registry.example.com",
      ]);
    });

    it("falls back to 'npm install' when bun is not on PATH but npm is", async () => {
      spyOn(Bun, "which").mockImplementation((binary: string) =>
        binary === "npm" ? "/usr/bin/npm" : null,
      );
      const { manager, calls } = makeManager();

      await manager.install(makeDescriptor("plugin-a"));

      expect(calls[0]).toEqual([
        "npm",
        "install",
        "plugin-a@1.0.0",
        "--registry=https://registry.example.com",
      ]);
    });

    it("constructs without error when neither bun nor npm is on PATH", () => {
      spyOn(Bun, "which").mockImplementation(() => null);

      expect(() => makeManager()).not.toThrow();
    });

    it("rejects install() when neither bun nor npm is on PATH and no installCommand is given", async () => {
      spyOn(Bun, "which").mockImplementation(() => null);
      const { manager, calls } = makeManager();

      await expect(manager.install(makeDescriptor("plugin-a"))).rejects.toThrow(
        "Neither 'bun' nor 'npm' found on PATH",
      );
      expect(calls).toEqual([]);
    });

    it("rejects uninstall() when neither bun nor npm is on PATH and no installCommand is given", async () => {
      spyOn(Bun, "which").mockImplementation(() => null);
      const { manager, calls } = makeManager();

      await expect(manager.uninstall("plugin-a")).rejects.toThrow(
        "Neither 'bun' nor 'npm' found on PATH",
      );
      expect(calls).toEqual([]);
    });

    it("resolves the default command once a package manager is available on PATH", async () => {
      const which = spyOn(Bun, "which").mockImplementation(() => null);
      const { manager, calls } = makeManager();
      await expect(manager.install(makeDescriptor("plugin-a"))).rejects.toThrow(
        "Neither 'bun' nor 'npm' found on PATH",
      );

      which.mockImplementation((binary: string) =>
        binary === "npm" ? "/usr/bin/npm" : null,
      );
      await manager.install(makeDescriptor("plugin-a"));

      expect(calls[0]).toEqual([
        "npm",
        "install",
        "plugin-a@1.0.0",
        "--registry=https://registry.example.com",
      ]);
    });

    it("uses an explicit installCommand even when its binary would not be the auto-detected default", async () => {
      spyOn(Bun, "which").mockImplementation(() => "/usr/bin/found");
      const { manager, calls } = makeManager("npm install");

      await manager.install(makeDescriptor("plugin-a"));

      expect(calls[0]).toEqual([
        "npm",
        "install",
        "plugin-a@1.0.0",
        "--registry=https://registry.example.com",
      ]);
    });

    it("rejects install() when an explicit installCommand's binary is not on PATH", async () => {
      spyOn(Bun, "which").mockImplementation(() => null);
      const { manager, calls } = makeManager("yarn add");

      await expect(manager.install(makeDescriptor("plugin-a"))).rejects.toThrow(
        "Install command binary 'yarn' not found on PATH",
      );
      expect(calls).toEqual([]);
    });
  });

  describe("resolveForPlatform()", () => {
    const originalPlatform = process.platform;

    afterEach(() => {
      Object.defineProperty(process, "platform", { value: originalPlatform });
      spyOn(Bun, "which").mockRestore();
    });

    it("leaves the command untouched on non-win32 platforms", () => {
      Object.defineProperty(process, "platform", { value: "linux" });

      expect(resolveForPlatform(["npm", "install", "foo"])).toEqual([
        "npm",
        "install",
        "foo",
      ]);
    });

    it("wraps a resolved .cmd shim through cmd.exe on win32", () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      spyOn(Bun, "which").mockImplementation((binary: string) =>
        binary === "npm" ? "C:\\Program Files\\nodejs\\npm.CMD" : null,
      );

      expect(resolveForPlatform(["npm", "install", "foo"])).toEqual([
        "cmd.exe",
        "/d",
        "/s",
        "/c",
        "C:\\Program Files\\nodejs\\npm.CMD",
        "install",
        "foo",
      ]);
    });

    it("does not wrap a resolved non-shim executable on win32", () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      spyOn(Bun, "which").mockImplementation((binary: string) =>
        binary === "bun" ? "C:\\Users\\me\\.bun\\bin\\bun.exe" : null,
      );

      expect(resolveForPlatform(["bun", "add", "foo"])).toEqual([
        "C:\\Users\\me\\.bun\\bin\\bun.exe",
        "add",
        "foo",
      ]);
    });

    it("falls back to the bare binary name on win32 if Bun.which cannot resolve it", () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      spyOn(Bun, "which").mockImplementation(() => null);

      expect(resolveForPlatform(["npm", "install", "foo"])).toEqual([
        "npm",
        "install",
        "foo",
      ]);
    });
  });

  describe("setSpawn()", () => {
    it("delegates uninstall() to the injected SpawnInterface instead of Bun.spawn", async () => {
      await mkdir(path.join(nodeModulesDir, "my-plugin"), { recursive: true });
      await Bun.write(
        path.join(nodeModulesDir, "my-plugin", "package.json"),
        JSON.stringify({
          name: "my-plugin",
          version: "1.0.0",
          [NAMESPACE]: { extensionPoints: ["ep1"] },
        }),
      );

      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
      );

      const calls: Array<{ command: ReadonlyArray<string>; cwd: string }> = [];
      const fakeSpawn: SpawnInterface = {
        spawn: (command, options) => {
          calls.push({ command, cwd: options.cwd });
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      };
      manager.setSpawn(fakeSpawn);

      await manager.uninstall("my-plugin");

      // the remove command, plus a follow-up "bun install" re-prune workaround (see
      // NpmPluginManager.uninstall's bun-orphaned-dependency comment)
      expect(calls.length).toBeGreaterThanOrEqual(1);
      expect(calls[0].command).toContain("my-plugin");
      expect(calls[0].cwd).toEqual(path.dirname(nodeModulesDir));
    });

    it("throws with the launch error message when the injected SpawnInterface fails to launch", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
      );

      const fakeSpawn: SpawnInterface = {
        spawn: () => Promise.resolve({ ok: false, error: new Error("ENOENT") }),
      };
      manager.setSpawn(fakeSpawn);

      await expect(manager.uninstall("my-plugin")).rejects.toThrow(
        "failed to launch: ENOENT",
      );
    });

    it("throws with the exit code when the injected SpawnInterface exits non-zero", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
      );

      const fakeSpawn: SpawnInterface = {
        spawn: () => Promise.resolve({ ok: false, exitCode: 7 }),
      };
      manager.setSpawn(fakeSpawn);

      await expect(manager.uninstall("my-plugin")).rejects.toThrow(
        "failed with exit code 7",
      );
    });

    it("passes installTimeoutMs through to the injected SpawnInterface", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
        {
          installTimeoutMs: 5_000,
        },
      );

      const calls: Array<{ timeoutMs: number | undefined }> = [];
      const fakeSpawn: SpawnInterface = {
        spawn: (_command, options) => {
          calls.push({ timeoutMs: options.timeoutMs });
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      };
      manager.setSpawn(fakeSpawn);

      await manager.uninstall("my-plugin");

      expect(calls[0].timeoutMs).toEqual(5_000);
    });

    it("throws a clear timeout error when the injected SpawnInterface reports timedOut", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
        {
          installTimeoutMs: 5_000,
        },
      );

      const fakeSpawn: SpawnInterface = {
        spawn: () => Promise.resolve({ ok: false, timedOut: true }),
      };
      manager.setSpawn(fakeSpawn);

      await expect(manager.uninstall("my-plugin")).rejects.toThrow(
        "timed out after 5000ms",
      );
    });
  });

  describe("raw Bun.spawn fallback timeout (no injected SpawnInterface)", () => {
    it("completes normally when the command finishes within installTimeoutMs", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
        {
          installCommand: `${process.execPath} -e`,
          installTimeoutMs: 10_000,
        },
      );

      // installCommand's binary is process.execPath, so the "package" arg becomes an inline
      // script that exits immediately - exercises the real Bun.spawn path without hanging.
      await expect(
        manager.uninstall('console.log("noop")'),
      ).resolves.toBeUndefined();
    });

    it("kills a hanging command and throws a clear timeout error instead of hanging forever", async () => {
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager(
        [] as unknown as NpmjsPluginRepository[],
        repo,
        {
          installCommand: `${process.execPath} -e`,
          installTimeoutMs: 50,
        },
      );

      // Deliberately hangs forever - exercises the timeout kill path. A short installTimeoutMs
      // (50ms) keeps this test fast; if the timeout mechanism were broken this test would hang
      // rather than fail cleanly.
      await expect(
        manager.uninstall("setInterval(() => {}, 1000)"),
      ).rejects.toThrow("timed out after 50ms");
    });
  });

  describe("provenance policy", () => {
    const FIXTURES = path.join(import.meta.dir, "..", "fixtures", "provenance");
    const REGISTRY = "https://registry.example.com";
    const ATTESTATIONS_URL = `${REGISTRY}/-/npm/v1/attestations/sigstore@5.0.3`;
    const POLICY = {
      allowedIdentities: [
        {
          repository: "sigstore/sigstore-js",
          workflow: ".github/workflows/release.yml",
        },
      ],
    };

    let integrity: string;
    let bundle: unknown;

    beforeAll(async () => {
      const tarball = await Bun.file(
        path.join(FIXTURES, "sigstore-5.0.3.tgz"),
      ).bytes();
      integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
      bundle = await Bun.file(path.join(FIXTURES, "bundle.slsa.json")).json();
    });

    interface Setup {
      distIntegrity?: string;
      attestations?: unknown;
      lockIntegrity?: string;
      policy?:
        typeof POLICY | { allowedIdentities: Array<{ repository: string }> };
    }

    function setup({
      distIntegrity,
      attestations,
      lockIntegrity,
      policy,
    }: Setup = {}) {
      const fetched: string[] = [];
      const remote = new NpmjsPluginRepository({
        name: "registry",
        registryUrl: REGISTRY,
        packageJsonNamespace: NAMESPACE,
      });
      remote.setFetch({
        fetch: (url: string) => {
          fetched.push(url);
          if (url.startsWith(`${REGISTRY}/-/v1/search`)) {
            return Promise.resolve(Response.json({ objects: [] }));
          }
          if (url === `${REGISTRY}/sigstore/5.0.3`) {
            return Promise.resolve(
              Response.json({
                name: "sigstore",
                version: "5.0.3",
                dist: { integrity: distIntegrity ?? integrity },
              }),
            );
          }
          if (url === ATTESTATIONS_URL && attestations !== undefined) {
            return Promise.resolve(Response.json(attestations));
          }
          return Promise.resolve(new Response("not found", { status: 404 }));
        },
      });
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager([remote], repo, {
        installCommand: "bun add",
        provenancePolicy: policy ?? POLICY,
      });
      const calls: Array<ReadonlyArray<string>> = [];
      manager.setSpawn({
        spawn: async (command, options) => {
          calls.push(command);
          if (command[1] === "add") {
            await mkdir(path.join(nodeModulesDir, "sigstore"), {
              recursive: true,
            });
            await Bun.write(
              path.join(nodeModulesDir, "sigstore", "package.json"),
              JSON.stringify({
                name: "sigstore",
                version: "5.0.3",
                main: "index.js",
              }),
            );
            await Bun.write(
              path.join(nodeModulesDir, "sigstore", "index.js"),
              "export {};\n",
            );
            await Bun.write(
              path.join(options.cwd, "bun.lock"),
              `{\n  "lockfileVersion": 1,\n  "packages": {\n    "sigstore": ["sigstore@5.0.3", "", {}, "${lockIntegrity ?? integrity}"],\n  },\n}\n`,
            );
          }
          return { ok: true, exitCode: 0 };
        },
      });
      return { manager, repo, calls, fetched };
    }

    const slsa = () => ({
      attestations: [
        {
          predicateType:
            "https://github.com/npm/attestation/tree/main/specs/publish/v0.1",
        },
        { predicateType: "https://slsa.dev/provenance/v1", bundle },
      ],
    });

    function recordPath(): string {
      return path.join(path.dirname(nodeModulesDir), PROVENANCE_RECORD_FILE);
    }

    it("installs a version with provenance from an allowed identity and records its integrity", async () => {
      const { manager, repo, calls } = setup({ attestations: slsa() });

      await manager.install(makeDescriptor("sigstore", "5.0.3"));

      expect(calls.length).toBe(1);
      expect(calls[0]).toContain("sigstore@5.0.3");
      expect(await Bun.file(recordPath()).json()).toEqual({
        sigstore: { version: "5.0.3", integrity },
      });
      expect(await repo.getInstalledIntegrity("sigstore")).toEqual(integrity);
    });

    it("refuses a version without provenance before installing it", async () => {
      const { manager, calls } = setup();

      const error = await manager
        .install(makeDescriptor("sigstore", "5.0.3"))
        .catch((e) => e);

      expect(error).toBeInstanceOf(ProvenanceError);
      expect((error as ProvenanceError).reason).toEqual("missing-attestation");
      expect((error as ProvenanceError).message).toContain("sigstore@5.0.3");
      expect(calls.length).toBe(0);
      expect(await Bun.file(recordPath()).exists()).toBe(false);
    });

    it("refuses a version whose attestations have no SLSA provenance", async () => {
      const { manager, calls } = setup({ attestations: { attestations: [] } });

      const error = await manager
        .install(makeDescriptor("sigstore", "5.0.3"))
        .catch((e) => e);

      expect((error as ProvenanceError).reason).toEqual("missing-attestation");
      expect(calls.length).toBe(0);
    });

    it("refuses provenance from an identity the policy doesn't allow", async () => {
      const { manager, calls } = setup({
        attestations: slsa(),
        policy: { allowedIdentities: [{ repository: "other/repo" }] },
      });

      const error = await manager
        .install(makeDescriptor("sigstore", "5.0.3"))
        .catch((e) => e);

      expect((error as ProvenanceError).reason).toEqual("identity-not-allowed");
      expect(calls.length).toBe(0);
    });

    it("refuses a version whose dist.integrity differs from the attested digest", async () => {
      const other = `sha512-${createHash("sha512").update("other").digest("base64")}`;
      const { manager, calls } = setup({
        attestations: slsa(),
        distIntegrity: other,
      });

      const error = await manager
        .install(makeDescriptor("sigstore", "5.0.3"))
        .catch((e) => e);

      expect((error as ProvenanceError).reason).toEqual("digest-mismatch");
      expect(calls.length).toBe(0);
    });

    it("removes the package if the installed integrity differs from the verified one", async () => {
      const { manager, calls } = setup({
        attestations: slsa(),
        lockIntegrity: "sha512-other",
      });

      const error = await manager
        .install(makeDescriptor("sigstore", "5.0.3"))
        .catch((e) => e);

      expect((error as ProvenanceError).reason).toEqual("digest-mismatch");
      expect(calls.map((c) => c.slice(0, 2).join(" "))).toEqual([
        "bun add",
        "bun remove",
      ]);
      expect(await Bun.file(recordPath()).exists()).toBe(false);
    });

    it("forgets the recorded integrity on uninstall", async () => {
      const { manager } = setup({ attestations: slsa() });
      await manager.install(makeDescriptor("sigstore", "5.0.3"));

      await manager.uninstall("sigstore");

      expect(await Bun.file(recordPath()).json()).toEqual({});
    });

    it("fetches no attestation with no policy", async () => {
      const fetched: string[] = [];
      const remote = new NpmjsPluginRepository({
        name: "registry",
        registryUrl: REGISTRY,
        packageJsonNamespace: NAMESPACE,
      });
      remote.setFetch({
        fetch: (url: string) => {
          fetched.push(url);
          return Promise.resolve(Response.json({ objects: [] }));
        },
      });
      const repo = new NpmPluginRepository({
        nodeModulesPath: nodeModulesDir,
        packageJsonNamespace: NAMESPACE,
      });
      const manager = new NpmPluginManager([remote], repo, {
        installCommand: "bun add",
      });
      const calls: Array<ReadonlyArray<string>> = [];
      manager.setSpawn({
        spawn: (command) => {
          calls.push(command);
          return Promise.resolve({ ok: true, exitCode: 0 });
        },
      });

      await manager.install(makeDescriptor("sigstore", "5.0.3"));

      expect(calls.length).toBe(1);
      expect(
        fetched.some((url) => url.includes("/-/npm/v1/attestations/")),
      ).toBe(false);
      expect(await Bun.file(recordPath()).exists()).toBe(false);
    });
  });
});
