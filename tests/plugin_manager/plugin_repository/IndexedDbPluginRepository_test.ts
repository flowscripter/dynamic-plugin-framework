import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import * as Runtime from "../../../src/shared/Runtime.ts";
import IndexedDbPluginRepository from "../../../src/plugin_manager/plugin_repository/IndexedDbPluginRepository.ts";
import type { ManifestEntry } from "../../../src/plugin_manager/plugin_repository/InstallTarget.ts";
import type VersionedPluginDescriptor from "../../../src/api/plugin_repository/VersionedPluginDescriptor.ts";

const FIXTURE_URL = new URL("../../fixtures/ValidPlugin1.ts", import.meta.url)
  .href;

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/plugin.js") {
        return new Response("export default { extensionDescriptors: [] };");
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

function makeEntry(pluginId: string, bundlePath = pluginId): ManifestEntry {
  return {
    pluginId,
    bundlePath,
    pluginData: { foo: "bar" },
    extensionPoints: ["foo"],
    name: "plugin1",
    version: "1.0.0",
    dependencies: [{ name: "dep", versionRange: "^1.0.0" }],
  };
}

function makeDescriptor(pluginId: string): VersionedPluginDescriptor {
  return {
    pluginId,
    extensionPoints: ["foo"],
    name: "plugin1",
    version: "1.0.0",
  };
}

let databaseCount = 0;
function newDatabaseName(): string {
  databaseCount++;
  return `test-db-${databaseCount}`;
}

describe("IndexedDbPluginRepository", () => {
  describe("without IndexedDB", () => {
    test("constructor throws", () => {
      expect(globalThis.indexedDB).toBeUndefined();
      expect(() => new IndexedDbPluginRepository()).toThrow(
        "IndexedDB is not available in this runtime",
      );
    });
  });

  describe("with IndexedDB", () => {
    beforeEach(() => {
      globalThis.indexedDB = new IDBFactory();
    });

    afterEach(() => {
      delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    });

    test("defaults the database name", () => {
      expect(new IndexedDbPluginRepository().databaseName).toBe(
        "flowscripter-plugins",
      );
    });

    test("starts with an empty manifest", async () => {
      const repo = new IndexedDbPluginRepository({
        databaseName: newDatabaseName(),
      });
      expect(await repo.readManifest()).toEqual([]);
    });

    test("records persist across instances on the same database name", async () => {
      const databaseName = newDatabaseName();
      const entry = makeEntry(`${baseUrl}/plugin.js`);
      await new IndexedDbPluginRepository({ databaseName }).writeManifest([
        entry,
      ]);

      const repo = new IndexedDbPluginRepository({ databaseName });
      expect(await repo.readManifest()).toEqual([entry]);

      const listed: VersionedPluginDescriptor[] = [];
      for await (const d of repo.getPlugins()) {
        listed.push(d);
      }
      expect(listed).toHaveLength(1);
      expect(listed[0]!.pluginId).toBe(entry.pluginId);
      expect(listed[0]!.pluginData?.get("foo")).toBe("bar");
      expect(listed[0]!.dependencies).toEqual(entry.dependencies);

      expect((await repo.getPlugin(entry.pluginId))?.name).toBe("plugin1");
      expect(await repo.getPlugin("unknown")).toBeUndefined();

      expect(await new IndexedDbPluginRepository().readManifest()).toEqual([]);
    });

    test("writeManifest replaces all records", async () => {
      const repo = new IndexedDbPluginRepository({
        databaseName: newDatabaseName(),
      });
      await repo.writeManifest([makeEntry("a"), makeEntry("b")]);
      await repo.writeManifest([makeEntry("b")]);
      expect((await repo.readManifest()).map((e) => e.pluginId)).toEqual(["b"]);
    });

    test("storeBundle checks the URL and returns it unchanged", async () => {
      const repo = new IndexedDbPluginRepository({
        databaseName: newDatabaseName(),
      });
      const fetched: string[] = [];
      const fetchFn = (input: string) => {
        fetched.push(input);
        return fetch(input);
      };
      const url = `${baseUrl}/plugin.js`;
      expect(await repo.storeBundle(makeDescriptor(url), fetchFn)).toBe(url);
      expect(fetched).toEqual([url]);

      await expect(
        repo.storeBundle(makeDescriptor(`${baseUrl}/missing.js`), fetchFn),
      ).rejects.toThrow(
        `Failed to fetch bundle from ${baseUrl}/missing.js: Not Found`,
      );
    });

    test("removeBundle does nothing", async () => {
      const repo = new IndexedDbPluginRepository({
        databaseName: newDatabaseName(),
      });
      const entry = makeEntry(`${baseUrl}/plugin.js`);
      await repo.writeManifest([entry]);
      await repo.removeBundle(entry);
      expect(await repo.readManifest()).toEqual([entry]);
    });

    test("scans and loads an installed plugin from its bundle path", async () => {
      const repo = new IndexedDbPluginRepository({
        databaseName: newDatabaseName(),
      });
      await repo.writeManifest([makeEntry("plugin1", FIXTURE_URL)]);

      const entries = [];
      for await (const e of repo.scanForExtensions("foo")) {
        entries.push(e);
      }
      expect(entries).toHaveLength(1);
      expect(entries[0]!.pluginId).toBe("plugin1");
      expect(entries[0]!.extensionData?.get("foo")).toBe("bar");

      for await (const _ of repo.scanForExtensions("other")) {
        throw new Error("unexpected extension");
      }

      const descriptor = await repo.getExtensionDescriptorFromExtensionEntry(
        entries[0]!,
      );
      expect(descriptor.extensionPoint).toBe("foo");

      await expect(
        repo.getExtensionDescriptorFromExtensionEntry({
          ...entries[0]!,
          extensionId: "5",
        }),
      ).rejects.toThrow("Extension ID 5 is unknown");
      await expect(
        repo.getExtensionDescriptorFromExtensionEntry({
          ...entries[0]!,
          pluginId: "nope",
        }),
      ).rejects.toThrow("Plugin ID nope is unknown");
    });

    describe("in a browser", () => {
      let spy: ReturnType<typeof spyOn>;

      beforeEach(() => {
        spy = spyOn(Runtime, "isBunRuntime").mockReturnValue(false);
      });

      afterEach(() => {
        spy.mockRestore();
      });

      test("an entry whose URL no longer serves stays listed and fails to load", async () => {
        const repo = new IndexedDbPluginRepository({
          databaseName: newDatabaseName(),
        });
        const url = `${baseUrl}/gone.js`;
        await repo.writeManifest([makeEntry(url)]);

        const listed: string[] = [];
        for await (const d of repo.getPlugins()) {
          listed.push(d.pluginId);
        }
        expect(listed).toEqual([url]);

        const warn = spyOn(console, "warn").mockImplementation(() => {});
        try {
          for await (const _ of repo.scanForExtensions("foo")) {
            throw new Error("unexpected extension");
          }
          expect(warn).toHaveBeenCalledTimes(1);
          expect(String(warn.mock.calls[0]![0])).toContain(url);
        } finally {
          warn.mockRestore();
        }

        await expect(
          repo.getExtensionDescriptorFromExtensionEntry({
            pluginId: url,
            extensionId: "0",
            extensionPoint: "foo",
          }),
        ).rejects.toThrow(`Failed to import plugin from ${url}`);
      });
    });
  });
});
