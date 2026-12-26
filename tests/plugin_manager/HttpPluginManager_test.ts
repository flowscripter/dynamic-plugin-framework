import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import HttpPluginManager from "../../src/plugin_manager/HttpPluginManager.ts";
import LocalFolderPluginRepository from "../../src/plugin_manager/plugin_repository/LocalFolderPluginRepository.ts";
import IndexedDbPluginRepository from "../../src/plugin_manager/plugin_repository/IndexedDbPluginRepository.ts";
import type InstallTarget from "../../src/plugin_manager/plugin_repository/InstallTarget.ts";
import type SearchQuery from "../../src/api/plugin_repository/SearchQuery.ts";
import type VersionedPluginDescriptor from "../../src/api/plugin_repository/VersionedPluginDescriptor.ts";
import HttpManifestPluginRepository from "../../src/plugin_manager/plugin_repository/HttpManifestPluginRepository.ts";
import { ANSWER_WASM, wasmPluginSource } from "../fixtures/WasmAsset.ts";
import type ExtensionEntry from "../../src/api/plugin_repository/ExtensionEntry.ts";
import type ExtensionDescriptor from "../../src/api/plugin/ExtensionDescriptor.ts";

const MANIFEST_FILE = "manifest.json";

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
  constructor(public readonly descriptors: VersionedPluginDescriptor[]) {}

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
  ): Promise<Readonly<VersionedPluginDescriptor> | undefined> {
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

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(tmpdir(), "http-manager-test-"));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("HttpPluginManager", () => {
  describe("search()", () => {
    it("yields descriptors from a single remote", async () => {
      const remote = new MockRemote([
        makeDescriptor("plugin-a"),
        makeDescriptor("plugin-b"),
      ]);
      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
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
      const manager = new HttpPluginManager(
        [remote1, remote2] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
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
      const manager = new HttpPluginManager(
        [] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      await expect(manager.install(makeDescriptor("plugin-a"))).rejects.toThrow(
        "not found in any configured remote repository",
      );
    });
  });

  describe("uninstall()", () => {
    it("throws when another plugin depends on the target plugin", async () => {
      const manifest = [
        {
          pluginId: "plugin-a",
          bundlePath: "/some/path/a.js",
          extensionPoints: ["ep1"],
          name: "plugin-a",
          version: "1.0.0",
          dependencies: [{ name: "plugin-b", versionRange: "^1.0.0" }],
        },
        {
          pluginId: "plugin-b",
          bundlePath: "/some/path/b.js",
          extensionPoints: ["ep1"],
          name: "plugin-b",
          version: "1.0.0",
        },
      ];
      await Bun.write(
        path.join(tmpDir, MANIFEST_FILE),
        JSON.stringify(manifest),
      );

      const repo = new LocalFolderPluginRepository(tmpDir, MANIFEST_FILE);
      const manager = new HttpPluginManager(
        [] as unknown as HttpManifestPluginRepository[],
        repo,
      );

      await expect(manager.uninstall("plugin-b")).rejects.toThrow("plugin-a");
    });

    it("throws when plugin is not installed", async () => {
      await Bun.write(path.join(tmpDir, MANIFEST_FILE), JSON.stringify([]));

      const repo = new LocalFolderPluginRepository(tmpDir, MANIFEST_FILE);
      const manager = new HttpPluginManager(
        [] as unknown as HttpManifestPluginRepository[],
        repo,
      );

      await expect(manager.uninstall("not-installed")).rejects.toThrow(
        "not installed",
      );
    });
  });

  describe("checkForUpdates()", () => {
    it("yields entries where remote has a higher version", async () => {
      const local = new MockRemote([
        makeDescriptor("my-plugin", "1.0.0", "my-plugin"),
      ]);
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "2.0.0", "my-plugin"),
      ]);

      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        local as unknown as LocalFolderPluginRepository,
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

      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        local as unknown as LocalFolderPluginRepository,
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

      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        local as unknown as LocalFolderPluginRepository,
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

      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        local as unknown as LocalFolderPluginRepository,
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
        makeDescriptor("plugin-c", "3.0.0", "plugin-c"),
      ]);
      const remote = new MockRemote([
        makeDescriptor("plugin-a", "1.5.0", "plugin-a"),
        makeDescriptor("plugin-b", "2.0.0", "plugin-b"),
        makeDescriptor("plugin-c", "2.9.9", "plugin-c"),
      ]);

      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        local as unknown as LocalFolderPluginRepository,
      );
      const updates: { descriptor: Readonly<VersionedPluginDescriptor> }[] = [];
      for await (const u of manager.checkForUpdates()) {
        updates.push(u);
      }

      expect(updates.length).toEqual(1);
      expect(updates[0].descriptor.name).toEqual("plugin-a");
    });

    it("throws when no remotes configured and no explicit remote given", async () => {
      const manager = new HttpPluginManager(
        [] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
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
      const manager = new HttpPluginManager(
        [remote1, remote2] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(true);
    });

    it("returns true when the plugin is found on a later remote after an earlier miss", async () => {
      const remote1 = new MockRemote([]);
      const remote2 = new MockRemote([
        makeDescriptor("my-plugin", "1.0.0", "my-plugin"),
      ]);
      const manager = new HttpPluginManager(
        [remote1, remote2] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(true);
    });

    it("returns false when the plugin is not found on any remote", async () => {
      const remote1 = new MockRemote([makeDescriptor("other-plugin")]);
      const remote2 = new MockRemote([]);
      const manager = new HttpPluginManager(
        [remote1, remote2] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(false);
    });

    it("returns false when no remotes are configured", async () => {
      const manager = new HttpPluginManager(
        [] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin")).toEqual(false);
    });

    it("returns true when the requested version matches the remote's current version", async () => {
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "1.2.3", "my-plugin"),
      ]);
      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin", "1.2.3")).toEqual(true);
    });

    it("returns false when the requested version does not match the remote's current version", async () => {
      const remote = new MockRemote([
        makeDescriptor("my-plugin", "1.2.3", "my-plugin"),
      ]);
      const manager = new HttpPluginManager(
        [remote] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      expect(await manager.checkAvailable("my-plugin", "9.9.9")).toEqual(false);
    });
  });

  describe("registerExtensions() / getRegisteredExtensions()", () => {
    it("returns empty array for unregistered extension point after registerExtensions", async () => {
      const manager = new HttpPluginManager(
        [] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      await manager.registerExtensions("ep1");
      const results = await manager.getRegisteredExtensions("ep1");
      expect(results.length).toEqual(0);
    });

    it("returns empty array for never-registered extension point", async () => {
      const manager = new HttpPluginManager(
        [] as unknown as HttpManifestPluginRepository[],
        new MockLocal() as unknown as LocalFolderPluginRepository,
      );

      const results = await manager.getRegisteredExtensions("ep-unknown");
      expect(results.length).toEqual(0);
    });
  });
});

describe("HttpPluginManager install and uninstall", () => {
  const BUNDLE_SOURCE = "export default { extensionDescriptors: [] };";
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname.endsWith(".js")) {
          return new Response(BUNDLE_SOURCE);
        }
        return new Response("Not Found", {
          status: 404,
          statusText: "Not Found",
        });
      },
    });
    baseUrl = `http://localhost:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  function remotePlugins(): VersionedPluginDescriptor[] {
    return [
      {
        pluginId: `${baseUrl}/dependent.js`,
        extensionPoints: ["ep1"],
        pluginData: new Map([["foo", "bar"]]),
        scope: "@scope",
        name: "dependent",
        version: "1.2.3",
        dependencies: [
          { scope: "@scope", name: "base", versionRange: "^1.0.0" },
        ],
      },
      {
        pluginId: `${baseUrl}/base.js`,
        extensionPoints: ["ep1"],
        scope: "@scope",
        name: "base",
        version: "1.0.0",
      },
    ];
  }

  it("writes the same bundle file name and manifest to a LocalFolderPluginRepository", async () => {
    const [dependent, base] = remotePlugins();
    const repo = new LocalFolderPluginRepository(tmpDir, MANIFEST_FILE);
    const manager = new HttpPluginManager(
      [
        new MockRemote([
          dependent!,
          base!,
        ]) as unknown as HttpManifestPluginRepository,
      ],
      repo,
    );

    await manager.install(dependent!, { includeDependencies: true });

    const basePath = path.join(tmpDir, "scope__base@1.0.0.js");
    const dependentPath = path.join(tmpDir, "scope__dependent@1.2.3.js");
    expect(await Bun.file(basePath).text()).toBe(BUNDLE_SOURCE);
    expect(await Bun.file(dependentPath).text()).toBe(BUNDLE_SOURCE);
    expect(
      JSON.parse(await Bun.file(path.join(tmpDir, MANIFEST_FILE)).text()),
    ).toEqual([
      {
        pluginId: base!.pluginId,
        bundlePath: basePath,
        extensionPoints: ["ep1"],
        scope: "@scope",
        name: "base",
        version: "1.0.0",
      },
      {
        pluginId: dependent!.pluginId,
        bundlePath: dependentPath,
        pluginData: { foo: "bar" },
        extensionPoints: ["ep1"],
        scope: "@scope",
        name: "dependent",
        version: "1.2.3",
        dependencies: [
          { scope: "@scope", name: "base", versionRange: "^1.0.0" },
        ],
      },
    ]);

    await expect(manager.uninstall(base!.pluginId)).rejects.toThrow(
      "depends on it",
    );
    await manager.uninstall(dependent!.pluginId);
    expect(await Bun.file(dependentPath).exists()).toBeFalse();
    await manager.uninstall(base!.pluginId);
    expect(await Bun.file(basePath).exists()).toBeFalse();
    expect(await repo.readManifest()).toEqual([]);
  });

  it("uses the fetch supplied with setFetch and fails on a bundle which is not served", async () => {
    const repo = new LocalFolderPluginRepository(tmpDir, MANIFEST_FILE);
    const missing: VersionedPluginDescriptor = {
      pluginId: `${baseUrl}/missing`,
      extensionPoints: ["ep1"],
      name: "missing",
      version: "1.0.0",
    };
    const manager = new HttpPluginManager(
      [new MockRemote([missing]) as unknown as HttpManifestPluginRepository],
      repo,
    );
    const fetched: string[] = [];
    manager.setFetch({
      fetch: (input, init) => {
        fetched.push(input);
        return fetch(input, init);
      },
    });

    await expect(manager.install(missing)).rejects.toThrow(
      `Failed to fetch bundle from ${baseUrl}/missing: Not Found`,
    );
    expect(fetched).toEqual([`${baseUrl}/missing`]);
    expect(await repo.readManifest()).toEqual([]);
  });

  describe("with an IndexedDbPluginRepository", () => {
    beforeEach(() => {
      globalThis.indexedDB = new IDBFactory();
    });

    afterEach(() => {
      delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    });

    it("records the original URLs and refuses to uninstall a dependency", async () => {
      const [dependent, base] = remotePlugins();
      const target: InstallTarget = new IndexedDbPluginRepository({
        databaseName: "manager-test",
      });
      const manager = new HttpPluginManager(
        [
          new MockRemote([
            dependent!,
            base!,
          ]) as unknown as HttpManifestPluginRepository,
        ],
        target,
      );

      await manager.install(dependent!, { includeDependencies: true });
      await manager.install(dependent!, { includeDependencies: true });

      const installed = await target.readManifest();
      expect(installed.map((e) => [e.pluginId, e.bundlePath])).toEqual([
        [base!.pluginId, base!.pluginId],
        [dependent!.pluginId, dependent!.pluginId],
      ]);

      await expect(manager.uninstall(base!.pluginId)).rejects.toThrow(
        "depends on it",
      );
      await manager.uninstall(dependent!.pluginId);
      await manager.uninstall(base!.pluginId);
      expect(await target.readManifest()).toEqual([]);
    });
  });
});

describe("HttpPluginManager install of a plugin with assets", () => {
  let server: ReturnType<typeof Bun.serve>;
  let base: string;
  let assets: string[];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/manifest.json") {
          return Response.json([
            {
              bundleUrl: `${base}/plugins/wasm.js`,
              extensionPoints: ["ep1"],
              scope: "@scope",
              name: "wasm",
              version: "1.0.0",
              assets,
            },
          ]);
        }
        if (pathname === "/plugins/wasm.js") {
          return new Response(wasmPluginSource("./wasm/answer.wasm"));
        }
        if (pathname === "/plugins/wasm/answer.wasm") {
          return new Response(ANSWER_WASM);
        }
        return new Response("Not Found", {
          status: 404,
          statusText: "Not Found",
        });
      },
    });
    base = `http://localhost:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  function setup() {
    const repo = new LocalFolderPluginRepository(tmpDir, MANIFEST_FILE);
    const remote = new HttpManifestPluginRepository({
      manifestUrl: `${base}/manifest.json`,
      name: "remote",
      cacheFolder: path.join(tmpDir, "cache"),
    });
    return { repo, remote, manager: new HttpPluginManager([remote], repo) };
  }

  it("stores the assets beside the bundle in a LocalFolderPluginRepository, loads it and removes them on uninstall", async () => {
    assets = ["wasm/answer.wasm"];
    const { repo, remote, manager: m } = setup();
    await m.install((await remote.getPlugin(`${base}/plugins/wasm.js`))!);

    const folder = path.join(tmpDir, "scope__wasm@1.0.0");
    expect(
      await Bun.file(path.join(folder, "scope__wasm@1.0.0.js")).exists(),
    ).toBeTrue();
    expect(
      await Bun.file(path.join(folder, "wasm", "answer.wasm")).bytes(),
    ).toEqual(ANSWER_WASM);
    expect((await repo.readManifest())[0]!.assets).toEqual([
      "wasm/answer.wasm",
    ]);

    const entries = [];
    for await (const entry of repo.scanForExtensions("ep1")) {
      entries.push(entry);
    }
    expect(entries.length).toEqual(1);
    const extension = (await (
      await repo.getExtensionDescriptorFromExtensionEntry(entries[0]!)
    ).factory.create()) as { answer: number };
    expect(extension.answer).toEqual(42);

    await m.uninstall(`${base}/plugins/wasm.js`);

    expect(await Bun.file(folder).exists()).toBeFalse();
    expect(await readdir(tmpDir)).toEqual([MANIFEST_FILE]);
  });

  it("refuses to install a plugin with an asset path outside the bundle folder", async () => {
    assets = ["../answer.wasm"];
    const { repo, remote, manager: m } = setup();
    const descriptor = await remote.getPlugin(`${base}/plugins/wasm.js`);

    await expect(m.install(descriptor!)).rejects.toThrow(
      "Invalid plugin asset path '../answer.wasm'",
    );
    expect(await repo.readManifest()).toEqual([]);
  });
});
