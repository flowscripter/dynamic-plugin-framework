import type ExtensionDescriptor from "../../api/plugin/ExtensionDescriptor.ts";
import type ExtensionEntry from "../../api/plugin_repository/ExtensionEntry.ts";
import type VersionedPluginDescriptor from "../../api/plugin_repository/VersionedPluginDescriptor.ts";
import type FetchInterface from "../../api/fetch/FetchInterface.ts";
import type InstallTarget from "./InstallTarget.ts";
import type { ManifestEntry } from "./InstallTarget.ts";
import loadPlugin from "../util/PluginLoader.ts";

/**
 * Versioned plugin repository backed by a local folder containing plugin bundle files.
 *
 * Tracks installed plugins via a JSON manifest file (`manifestFileName`) written to
 * `pluginFolderPath`. Used as the local {@link InstallTarget} of {@link HttpPluginManager} under Bun:
 * installed bundles are written to `pluginFolderPath`.
 */
export default class LocalFolderPluginRepository implements InstallTarget {
  public constructor(
    public readonly pluginFolderPath: string,
    public readonly manifestFileName: string,
  ) {}

  private get manifestPath(): string {
    return `${this.pluginFolderPath}/${this.manifestFileName}`;
  }

  public async readManifest(): Promise<ManifestEntry[]> {
    const file = Bun.file(this.manifestPath);
    const exists = await file.exists();
    if (!exists) {
      return [];
    }
    const text = await file.text();
    return JSON.parse(text) as ManifestEntry[];
  }

  public async writeManifest(entries: ManifestEntry[]): Promise<void> {
    await Bun.write(this.manifestPath, JSON.stringify(entries, null, 2));
  }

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

    const safeName = descriptor.scope
      ? `${descriptor.scope.replace("@", "")}__${descriptor.name}@${descriptor.version}.js`
      : `${descriptor.name}@${descriptor.version}.js`;
    const { mkdir } = await import("node:fs/promises");
    const path = await import("node:path");
    await mkdir(this.pluginFolderPath, { recursive: true });
    const bundlePath = path.join(this.pluginFolderPath, safeName);
    await Bun.write(bundlePath, response);
    return bundlePath;
  }

  public async removeBundle(entry: Readonly<ManifestEntry>): Promise<void> {
    try {
      await Bun.file(entry.bundlePath).exists();
      const { unlink } = await import("node:fs/promises");
      await unlink(entry.bundlePath);
    } catch {
      // ignore file removal errors
    }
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
      return Promise.reject(
        new Error(`Plugin ID ${extensionEntry.pluginId} is unknown`),
      );
    }
    const result = await loadPlugin(entry.bundlePath);
    if (!result.isValidPlugin || !result.plugin) {
      return Promise.reject(
        new Error(`Failed to load plugin from ${entry.bundlePath}`),
      );
    }
    const extensionId = parseInt(extensionEntry.extensionId);
    if (
      isNaN(extensionId) ||
      extensionId < 0 ||
      extensionId >= result.plugin.extensionDescriptors.length
    ) {
      return Promise.reject(
        new Error(`Extension ID ${extensionEntry.extensionId} is unknown`),
      );
    }
    return result.plugin.extensionDescriptors[extensionId]!;
  }
}
