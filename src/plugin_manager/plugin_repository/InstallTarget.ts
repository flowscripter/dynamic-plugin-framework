import type VersionedPluginRepository from "../../api/plugin_repository/VersionedPluginRepository.ts";
import type VersionedPluginDescriptor from "../../api/plugin_repository/VersionedPluginDescriptor.ts";
import type FetchInterface from "../../api/fetch/FetchInterface.ts";

/**
 * A record of one installed plugin, as kept by an {@link InstallTarget}.
 */
export interface ManifestEntry {
  pluginId: string;
  bundlePath: string;
  pluginData?: Record<string, string>;
  extensionPoints: string[];
  scope?: string;
  name: string;
  version: string;
  dependencies?: Array<{ scope?: string; name: string; versionRange: string }>;
  /**
   * The asset paths of the plugin, relative to the bundle, as in
   * {@link VersionedPluginDescriptor.assets}.
   */
  assets?: string[];
}

/**
 * A {@link VersionedPluginRepository} which {@link HttpPluginManager} can install plugins into.
 *
 * Implemented by {@link LocalFolderPluginRepository} (Bun: bundle files in a folder) and
 * {@link IndexedDbPluginRepository} (browser: records in IndexedDB, bundles imported from their
 * original URL).
 */
export default interface InstallTarget extends VersionedPluginRepository {
  /**
   * @returns the records of all installed plugins.
   */
  readManifest(): Promise<ManifestEntry[]>;

  /**
   * Replaces the records of all installed plugins.
   */
  writeManifest(entries: ManifestEntry[]): Promise<void>;

  /**
   * Makes the bundle of the plugin available to load.
   *
   * @param descriptor the plugin to store, whose `pluginId` is the bundle URL.
   * @param fetchFn the fetch implementation to use.
   * @returns the value to record as {@link ManifestEntry.bundlePath}.
   */
  storeBundle(
    descriptor: Readonly<VersionedPluginDescriptor>,
    fetchFn: FetchInterface["fetch"],
  ): Promise<string>;

  /**
   * Removes whatever {@link storeBundle} stored for the entry.
   */
  removeBundle(entry: Readonly<ManifestEntry>): Promise<void>;
}
