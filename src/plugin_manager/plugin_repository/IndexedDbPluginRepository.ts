import type ExtensionDescriptor from "../../api/plugin/ExtensionDescriptor.ts";
import type ExtensionEntry from "../../api/plugin_repository/ExtensionEntry.ts";
import type VersionedPluginDescriptor from "../../api/plugin_repository/VersionedPluginDescriptor.ts";
import type FetchInterface from "../../api/fetch/FetchInterface.ts";
import type InstallTarget from "./InstallTarget.ts";
import type { ManifestEntry } from "./InstallTarget.ts";
import loadPlugin from "../util/PluginLoader.ts";

const STORE_NAME = "plugins";

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/**
 * Browser {@link InstallTarget} for {@link HttpPluginManager}, which records installed plugins in
 * IndexedDB.
 *
 * Each record keeps the original bundle URL as its `bundlePath`, and plugins are imported from
 * that URL: the bundle is never copied into a `blob:` or `data:` URL, as that would break the
 * plugin's relative asset URLs (such as a `.wasm` file served beside the bundle). The browser's
 * HTTP cache does the caching. After an uninstall the page needs a reload before the plugin is
 * gone from memory, because `import()` is cached.
 *
 * The database is opened on first use, with one object store `plugins` keyed by `pluginId`.
 */
export default class IndexedDbPluginRepository implements InstallTarget {
  public readonly databaseName: string;
  private database: Promise<IDBDatabase> | undefined;

  /**
   * @param databaseName the IndexedDB database to use, `flowscripter-plugins` by default.
   * @throws if IndexedDB is not available in this runtime.
   */
  public constructor({
    databaseName = "flowscripter-plugins",
  }: { databaseName?: string } = {}) {
    if (globalThis.indexedDB === undefined) {
      throw new Error("IndexedDB is not available in this runtime");
    }
    this.databaseName = databaseName;
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (!this.database) {
      const request = globalThis.indexedDB.open(this.databaseName, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE_NAME, { keyPath: "pluginId" });
      };
      this.database = requestToPromise(request);
    }
    return this.database;
  }

  public async readManifest(): Promise<ManifestEntry[]> {
    const database = await this.openDatabase();
    const transaction = database.transaction(STORE_NAME, "readonly");
    return (await requestToPromise(
      transaction.objectStore(STORE_NAME).getAll(),
    )) as ManifestEntry[];
  }

  public async writeManifest(entries: ManifestEntry[]): Promise<void> {
    const database = await this.openDatabase();
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    store.clear();
    for (const entry of entries) {
      store.put(entry);
    }
    await transactionDone(transaction);
  }

  /**
   * Fetches the bundle once, to check that it is served and to warm the HTTP cache.
   *
   * @returns the original bundle URL.
   */
  public async storeBundle(
    descriptor: Readonly<VersionedPluginDescriptor>,
    fetchFn: FetchInterface["fetch"],
  ): Promise<string> {
    const bundleUrl = descriptor.pluginId;
    const response = await fetchFn(bundleUrl);
    if (!response.ok) {
      throw new Error(
        `Failed to fetch bundle from ${bundleUrl}: ${response.statusText}`,
      );
    }
    await response.arrayBuffer();
    return bundleUrl;
  }

  /**
   * Does nothing: nothing is stored besides the record.
   */
  public removeBundle(_entry: Readonly<ManifestEntry>): Promise<void> {
    return Promise.resolve();
  }

  private entryToDescriptor(entry: ManifestEntry): VersionedPluginDescriptor {
    return {
      pluginId: entry.pluginId,
      extensionPoints: entry.extensionPoints,
      pluginData: entry.pluginData
        ? new Map(Object.entries(entry.pluginData))
        : undefined,
      scope: entry.scope,
      name: entry.name,
      version: entry.version,
      dependencies: entry.dependencies,
    };
  }

  private async *getPluginsAsyncIterable(): AsyncIterable<VersionedPluginDescriptor> {
    const entries = await this.readManifest();
    for (const entry of entries) {
      yield this.entryToDescriptor(entry);
    }
  }

  public getPlugins(): AsyncIterable<Readonly<VersionedPluginDescriptor>> {
    return this.getPluginsAsyncIterable();
  }

  public async getPlugin(
    pluginId: string,
  ): Promise<Readonly<VersionedPluginDescriptor> | undefined> {
    const entries = await this.readManifest();
    const entry = entries.find((e) => e.pluginId === pluginId);
    return entry ? this.entryToDescriptor(entry) : undefined;
  }

  private async *scanForExtensionsAsyncIterable(
    extensionPoint: string,
  ): AsyncIterable<ExtensionEntry> {
    const entries = await this.readManifest();
    for (const entry of entries) {
      if (!entry.extensionPoints.includes(extensionPoint)) {
        continue;
      }
      const result = await loadPlugin(entry.bundlePath);
      if (!result.isValidPlugin || !result.plugin) {
        console.warn(
          `Skipping installed plugin from ${entry.bundlePath}: ${result.error?.message ?? "not a valid plugin"}`,
        );
        continue;
      }
      for (let i = 0; i < result.plugin.extensionDescriptors.length; i++) {
        const ed = result.plugin.extensionDescriptors[i]!;
        if (ed.extensionPoint !== extensionPoint) {
          continue;
        }
        yield {
          pluginId: entry.pluginId,
          extensionId: `${i}`,
          extensionPoint,
          pluginData: entry.pluginData
            ? new Map(Object.entries(entry.pluginData))
            : undefined,
          extensionData: ed.extensionData,
        };
      }
    }
  }

  public scanForExtensions(
    extensionPoint: string,
  ): AsyncIterable<Readonly<ExtensionEntry>> {
    return this.scanForExtensionsAsyncIterable(extensionPoint);
  }

  public async getExtensionDescriptorFromExtensionEntry(
    extensionEntry: ExtensionEntry,
  ): Promise<Readonly<ExtensionDescriptor>> {
    const entries = await this.readManifest();
    const entry = entries.find((e) => e.pluginId === extensionEntry.pluginId);
    if (!entry) {
      throw new Error(`Plugin ID ${extensionEntry.pluginId} is unknown`);
    }
    const result = await loadPlugin(entry.bundlePath);
    if (!result.isValidPlugin || !result.plugin) {
      throw (
        result.error ??
        new Error(`Failed to load plugin from ${entry.bundlePath}`)
      );
    }
    const extensionId = parseInt(extensionEntry.extensionId);
    if (
      isNaN(extensionId) ||
      extensionId < 0 ||
      extensionId >= result.plugin.extensionDescriptors.length
    ) {
      throw new Error(`Extension ID ${extensionEntry.extensionId} is unknown`);
    }
    return result.plugin.extensionDescriptors[extensionId]!;
  }
}
