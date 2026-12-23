import { readdir } from "node:fs/promises";
import path from "node:path";
import type VersionedPluginRepository from "../../api/plugin_repository/VersionedPluginRepository.ts";
import type ExtensionDescriptor from "../../api/plugin/ExtensionDescriptor.ts";
import type ExtensionEntry from "../../api/plugin_repository/ExtensionEntry.ts";
import type VersionedPluginDescriptor from "../../api/plugin_repository/VersionedPluginDescriptor.ts";
import loadPlugin from "../util/PluginLoader.ts";
import type ProvenancePolicy from "../provenance/ProvenancePolicy.ts";
import ProvenanceError from "../provenance/ProvenanceError.ts";

/**
 * Name of the file, beside `node_modules`, holding the integrity verified for each plugin
 * installed with a provenance policy set.
 */
export const PROVENANCE_RECORD_FILE = "plugin-provenance.json";

type ProvenanceRecord = Record<string, { version: string; integrity: string }>;

interface PackageExports {
  [key: string]: string | PackageExports;
}

// Resolve the best entry file for a plugin package, preferring a pre-bundled "default"
// entry over the "bun" TypeScript source. In compiled Bun binaries, dynamic imports of
// TypeScript files that in turn import external packages via specifiers (e.g. peer deps)
// fail because package resolution doesn't cross into compiled-binary bundles.
async function resolvePluginEntry(pluginPath: string): Promise<string> {
  const pkgJsonPath = path.join(pluginPath, "package.json");
  const pkgFile = Bun.file(pkgJsonPath);
  if (!(await pkgFile.exists())) return pluginPath;

  const pkg = (await pkgFile.json()) as Record<string, unknown>;
  const exports = pkg["exports"] as PackageExports | undefined;
  const rootExport = exports?.["."] as PackageExports | undefined;

  const candidates: (string | undefined)[] = [
    rootExport?.["default"] as string | undefined,
    pkg["main"] as string | undefined,
    rootExport?.["bun"] as string | undefined,
  ];

  for (const rel of candidates) {
    if (!rel || typeof rel !== "string") continue;
    const abs = path.join(pluginPath, rel);
    if (await Bun.file(abs).exists()) return abs;
  }

  return pluginPath;
}

interface PackageJsonNamespaceData {
  extensionPoints?: string[];
  pluginDependencies?: Array<{
    scope?: string;
    name: string;
    versionRange: string;
  }>;
  pluginData?: Record<string, string>;
}

export interface NpmPluginRepositoryConfig {
  nodeModulesPath: string;
  packageJsonNamespace: string;
}

/**
 * {@link VersionedPluginRepository} backed by a local `node_modules` directory.
 *
 * Discovers installed plugins by scanning `nodeModulesPath` for packages that contain a
 * `packageJsonNamespace` key in their `package.json`. That key's value provides extension points,
 * dependencies, and pluginData. Used as the local installation target by {@link NpmPluginInstaller}.
 */
export default class NpmPluginRepository implements VersionedPluginRepository {
  public readonly nodeModulesPath: string;
  public readonly packageJsonNamespace: string;
  private provenancePolicy: ProvenancePolicy | undefined;

  public constructor(config: NpmPluginRepositoryConfig) {
    this.nodeModulesPath = config.nodeModulesPath;
    this.packageJsonNamespace = config.packageJsonNamespace;
  }

  /**
   * Sets the provenance policy, done by {@link NpmPluginManager} when it is given one. With a
   * policy set, a plugin is only loaded if the integrity of the installed package equals the
   * integrity verified when it was installed; any other plugin is refused like an invalid one.
   */
  public setProvenancePolicy(policy: ProvenancePolicy | undefined): void {
    this.provenancePolicy = policy;
  }

  private get provenanceRecordPath(): string {
    return path.join(
      path.dirname(this.nodeModulesPath),
      PROVENANCE_RECORD_FILE,
    );
  }

  private async readProvenanceRecord(): Promise<ProvenanceRecord> {
    const file = Bun.file(this.provenanceRecordPath);
    if (!(await file.exists())) return {};
    return (await file.json()) as ProvenanceRecord;
  }

  /**
   * Records the integrity verified for an installed plugin version.
   */
  public async recordVerifiedIntegrity(
    pluginId: string,
    version: string,
    integrity: string,
  ): Promise<void> {
    const record = await this.readProvenanceRecord();
    record[pluginId] = { version, integrity };
    await Bun.write(
      this.provenanceRecordPath,
      `${JSON.stringify(record, null, 2)}\n`,
    );
  }

  /**
   * Removes the verified integrity recorded for a plugin, if any.
   */
  public async forgetVerifiedIntegrity(pluginId: string): Promise<void> {
    const record = await this.readProvenanceRecord();
    if (!(pluginId in record)) return;
    delete record[pluginId];
    await Bun.write(
      this.provenanceRecordPath,
      `${JSON.stringify(record, null, 2)}\n`,
    );
  }

  /**
   * Returns the integrity (`sha512-<base64>`) of an installed package: its `package.json`
   * `_integrity`, or else its entry in `bun.lock` or `package-lock.json` beside `node_modules`.
   */
  public async getInstalledIntegrity(
    pluginId: string,
  ): Promise<string | undefined> {
    const pkgFile = Bun.file(
      path.join(this.nodeModulesPath, pluginId, "package.json"),
    );
    if (await pkgFile.exists()) {
      const integrity = ((await pkgFile.json()) as { _integrity?: unknown })
        ._integrity;
      if (typeof integrity === "string") return integrity;
    }
    const root = path.dirname(this.nodeModulesPath);
    const bunLock = Bun.file(path.join(root, "bun.lock"));
    if (await bunLock.exists()) {
      const lock = Bun.JSONC.parse(await bunLock.text()) as {
        packages?: Record<string, unknown[]>;
      };
      const integrity = lock.packages?.[pluginId]?.[3];
      if (typeof integrity === "string") return integrity;
    }
    const npmLock = Bun.file(path.join(root, "package-lock.json"));
    if (await npmLock.exists()) {
      const lock = (await npmLock.json()) as {
        packages?: Record<string, { integrity?: unknown }>;
      };
      const integrity = lock.packages?.[`node_modules/${pluginId}`]?.integrity;
      if (typeof integrity === "string") return integrity;
    }
    return undefined;
  }

  private async checkProvenance(
    pluginId: string,
    version: string,
  ): Promise<void> {
    if (this.provenancePolicy === undefined) return;
    const recorded = (await this.readProvenanceRecord())[pluginId];
    if (recorded === undefined || recorded.version !== version) {
      throw new ProvenanceError(
        "missing-attestation",
        `Plugin ${pluginId}@${version} refused: it was not installed with provenance verification`,
      );
    }
    if ((await this.getInstalledIntegrity(pluginId)) !== recorded.integrity) {
      throw new ProvenanceError(
        "digest-mismatch",
        `Plugin ${pluginId}@${version} refused: installed integrity does not match the verified integrity`,
      );
    }
  }

  private async *getPluginsAsyncIterable(): AsyncIterable<VersionedPluginDescriptor> {
    let topLevelDirs: string[];
    try {
      topLevelDirs = await readdir(this.nodeModulesPath);
    } catch {
      return;
    }

    for (const dirName of topLevelDirs) {
      if (dirName.startsWith(".") || dirName === "node_modules") {
        continue;
      }

      if (dirName.startsWith("@")) {
        // scoped packages: read subdirectory
        const scopedPath = path.join(this.nodeModulesPath, dirName);
        let scopedDirs: string[];
        try {
          scopedDirs = await readdir(scopedPath);
        } catch {
          continue;
        }
        for (const scopedName of scopedDirs) {
          if (scopedName.startsWith(".")) continue;
          const packageName = `${dirName}/${scopedName}`;
          // pass scope without the leading "@" so getPluginId() can prepend it correctly
          const descriptor = await this.readPackageDescriptor(
            packageName,
            dirName.slice(1),
          );
          if (descriptor) yield descriptor;
        }
      } else {
        const descriptor = await this.readPackageDescriptor(dirName, undefined);
        if (descriptor) yield descriptor;
      }
    }
  }

  private async readPackageDescriptor(
    packageName: string,
    scope: string | undefined,
  ): Promise<VersionedPluginDescriptor | undefined> {
    const pkgPath = path.join(
      this.nodeModulesPath,
      packageName,
      "package.json",
    );
    const file = Bun.file(pkgPath);
    const exists = await file.exists();
    if (!exists) return undefined;

    let pkg: Record<string, unknown>;
    try {
      const text = await file.text();
      pkg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return undefined;
    }

    const nsData = pkg[this.packageJsonNamespace] as
      PackageJsonNamespaceData | undefined;
    if (!nsData || !nsData.extensionPoints) return undefined;

    const version = (pkg["version"] as string | undefined) ?? "0.0.0";

    let pluginName: string;
    if (scope) {
      pluginName = packageName.slice(packageName.indexOf("/") + 1);
    } else {
      pluginName = packageName;
    }

    return {
      pluginId: packageName,
      extensionPoints: nsData.extensionPoints,
      pluginData: nsData.pluginData
        ? new Map(Object.entries(nsData.pluginData))
        : undefined,
      scope: scope,
      name: pluginName,
      version,
      dependencies: nsData.pluginDependencies,
    };
  }

  public getPlugins(): AsyncIterable<Readonly<VersionedPluginDescriptor>> {
    return this.getPluginsAsyncIterable();
  }

  public async getPlugin(
    pluginId: string,
  ): Promise<Readonly<VersionedPluginDescriptor> | undefined> {
    const scope = pluginId.startsWith("@")
      ? pluginId.slice(1, pluginId.indexOf("/"))
      : undefined;
    return this.readPackageDescriptor(pluginId, scope);
  }

  private async *scanForExtensionsAsyncIterable(
    extensionPoint: string,
  ): AsyncIterable<ExtensionEntry> {
    for await (const descriptor of this.getPluginsAsyncIterable()) {
      if (!descriptor.extensionPoints.includes(extensionPoint)) {
        continue;
      }
      try {
        await this.checkProvenance(descriptor.pluginId, descriptor.version);
      } catch {
        continue;
      }
      const pluginPath = path.join(this.nodeModulesPath, descriptor.pluginId);
      const entryPath = await resolvePluginEntry(pluginPath);
      const result = await loadPlugin(entryPath);
      if (!result.isValidPlugin || !result.plugin) {
        continue;
      }
      for (let i = 0; i < result.plugin.extensionDescriptors.length; i++) {
        const ed = result.plugin.extensionDescriptors[i]!;
        if (ed.extensionPoint !== extensionPoint) {
          continue;
        }
        yield {
          pluginId: descriptor.pluginId,
          extensionId: `${i}`,
          extensionPoint,
          pluginData: descriptor.pluginData,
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
    if (this.provenancePolicy !== undefined) {
      const descriptor = await this.getPlugin(extensionEntry.pluginId);
      await this.checkProvenance(
        extensionEntry.pluginId,
        descriptor?.version ?? "unknown",
      );
    }
    const pluginPath = path.join(this.nodeModulesPath, extensionEntry.pluginId);
    const entryPath = await resolvePluginEntry(pluginPath);
    const result = await loadPlugin(entryPath);
    if (!result.isValidPlugin || !result.plugin) {
      return Promise.reject(
        new Error(`Failed to load plugin ${extensionEntry.pluginId}`),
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
