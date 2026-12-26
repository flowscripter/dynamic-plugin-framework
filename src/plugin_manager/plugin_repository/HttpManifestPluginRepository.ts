import type MarketplacePluginRepository from "../../api/plugin_repository/MarketplacePluginRepository.ts";
import type ExtensionDescriptor from "../../api/plugin/ExtensionDescriptor.ts";
import type ExtensionEntry from "../../api/plugin_repository/ExtensionEntry.ts";
import type VersionedPluginDescriptor from "../../api/plugin_repository/VersionedPluginDescriptor.ts";
import type SearchQuery from "../../api/plugin_repository/SearchQuery.ts";
import type FetchCapable from "../../api/fetch/FetchCapable.ts";
import type FetchInterface from "../../api/fetch/FetchInterface.ts";
import defaultFetch from "../../api/fetch/defaultFetch.ts";
import loadPlugin, { type BundleCheck } from "../util/PluginLoader.ts";
import type ProvenancePolicy from "../provenance/ProvenancePolicy.ts";
import ProvenanceError from "../provenance/ProvenanceError.ts";

interface RemoteManifestEntry {
  bundleUrl: string;
  /**
   * Optional sha256 (lowercase hex) of the bundle. Checked when a provenance policy is set.
   */
  sha256?: string;
  /**
   * Optional URL of the Sigstore attestation bundle covering the bundle. Required when a
   * provenance policy is set.
   */
  attestationUrl?: string;
  /**
   * Optional paths, relative to the bundle, of files the bundle loads relative to its own URL
   * (e.g. a `.wasm`). Under Bun they are downloaded beside the cached or installed bundle.
   */
  assets?: string[];
  pluginData?: Record<string, string>;
  extensionPoints: string[];
  scope?: string;
  name: string;
  version: string;
  dependencies?: Array<{ scope?: string; name: string; versionRange: string }>;
}

/**
 * {@link MarketplacePluginRepository} backed by a remote JSON manifest file.
 *
 * Fetches a manifest from `manifestUrl` (an array of plugin entries) on first use and caches
 * it in memory. Supports free-text search across plugin name, scope, and extension point IDs.
 * Plugin bundles are downloaded and cached in `cacheFolder` when extensions are instantiated.
 *
 * If a `provenancePolicy` is given, a bundle is only imported if the Sigstore attestation at its
 * manifest entry's `attestationUrl` covers it and was signed by an identity the policy allows,
 * and its sha256 matches the entry's `sha256` if present. The verified sha256 is recorded beside
 * the cached bundle (`<bundle>.sha256`) and the cached file is checked against it before each
 * later import, without fetching the attestation again. A refused plugin is reported as an
 * invalid plugin with a {@link ProvenanceError}. With no policy nothing is verified and no
 * attestation is fetched.
 *
 * A manifest entry's `assets` lists files the bundle loads relative to its own URL (e.g. a
 * `.wasm`), as paths relative to the bundle. Under Bun they are downloaded beside the cached
 * bundle before it is imported. With a provenance policy each asset's digest must also be a
 * subject of the attestation, and is recorded and rechecked like the bundle's.
 */
export default class HttpManifestPluginRepository
  implements MarketplacePluginRepository, FetchCapable
{
  public readonly name: string;
  public readonly description?: string;
  public readonly author?: string;
  public readonly url: string;

  private readonly cacheFolder: string;
  private cachedManifest: RemoteManifestEntry[] | undefined;
  private fetchFn: FetchInterface["fetch"] = defaultFetch;
  private readonly provenancePolicy?: ProvenancePolicy;
  private readonly verifiedDigests = new Map<string, string>();

  public constructor({
    manifestUrl,
    name,
    description,
    author,
    cacheFolder,
    provenancePolicy,
  }: {
    manifestUrl: string;
    name: string;
    description?: string;
    author?: string;
    cacheFolder: string;
    provenancePolicy?: ProvenancePolicy;
  }) {
    this.url = manifestUrl;
    this.name = name;
    this.description = description;
    this.author = author;
    this.cacheFolder = cacheFolder;
    this.provenancePolicy = provenancePolicy;
  }

  public setFetch(fetchInterface: FetchInterface): void {
    this.fetchFn = fetchInterface.fetch.bind(fetchInterface);
  }

  private async fetchManifest(): Promise<RemoteManifestEntry[]> {
    if (this.cachedManifest) {
      return this.cachedManifest;
    }
    const response = await this.fetchFn(this.url);
    if (!response.ok) {
      throw new Error(
        `Failed to fetch manifest from ${this.url}: ${response.statusText}`,
      );
    }
    this.cachedManifest = (await response.json()) as RemoteManifestEntry[];
    return this.cachedManifest;
  }

  private bundleCheck(
    entry: RemoteManifestEntry | undefined,
    bundleUrl: string,
  ): BundleCheck | undefined {
    const policy = this.provenancePolicy;
    if (policy === undefined) {
      return undefined;
    }
    const label = entry
      ? `Plugin ${entry.scope ? `${entry.scope}/` : ""}${entry.name}`
      : "Plugin";
    const refuse = (err: unknown): never => {
      const reason =
        err instanceof ProvenanceError ? err.reason : "signature-failure";
      const message = err instanceof Error ? err.message : String(err);
      throw new ProvenanceError(
        reason,
        `${label} from ${bundleUrl} refused: ${message}`,
        {
          cause: err,
        },
      );
    };

    let attestation: unknown;
    const fetchAttestation = async (attestationUrl: string) => {
      if (attestation !== undefined) {
        return attestation;
      }
      try {
        const response = await this.fetchFn(attestationUrl);
        if (!response.ok) {
          throw new Error(`${response.status} ${response.statusText}`);
        }
        attestation = await response.json();
        return attestation;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new ProvenanceError(
          "fetch-failure",
          `failed to fetch attestation from ${attestationUrl}: ${message}`,
          { cause: err },
        );
      }
    };

    return async (data, localPath, cached, asset) => {
      const what = asset === undefined ? "bundle" : `asset ${asset}`;
      try {
        const { digestArtifact, verifyBundle } =
          await import("../provenance/verifyProvenance.ts");
        const digest = digestArtifact(data);
        const digestFile = Bun.file(`${localPath}.sha256`);
        const recorded =
          this.verifiedDigests.get(localPath) ??
          ((await digestFile.exists())
            ? (await digestFile.text()).trim()
            : undefined);

        if (cached && recorded !== undefined) {
          if (recorded !== digest.sha256) {
            throw new ProvenanceError(
              "digest-mismatch",
              `cached ${what} sha256 does not match the verified sha256`,
            );
          }
          this.verifiedDigests.set(localPath, recorded);
          return;
        }

        if (entry === undefined) {
          throw new ProvenanceError(
            "missing-attestation",
            "no manifest entry for the bundle",
          );
        }
        if (
          asset === undefined &&
          entry.sha256 !== undefined &&
          entry.sha256.toLowerCase() !== digest.sha256
        ) {
          throw new ProvenanceError(
            "digest-mismatch",
            "bundle sha256 does not match the manifest sha256",
          );
        }
        if (entry.attestationUrl === undefined) {
          throw new ProvenanceError(
            "missing-attestation",
            "manifest entry has no attestationUrl",
          );
        }

        try {
          verifyAttestation(
            await fetchAttestation(entry.attestationUrl),
            digest,
            policy,
            verifyBundle,
          );
        } catch (err) {
          if (
            asset !== undefined &&
            err instanceof ProvenanceError &&
            err.reason === "digest-mismatch"
          ) {
            throw new ProvenanceError(
              "digest-mismatch",
              `${what} digest is not a subject of the attestation`,
              { cause: err },
            );
          }
          throw err;
        }

        this.verifiedDigests.set(localPath, digest.sha256);
        await Bun.write(digestFile, `${digest.sha256}\n`);
      } catch (err) {
        refuse(err);
      }
    };
  }

  private async loadEntry(bundleUrl: string) {
    const entry = (await this.fetchManifest()).find(
      (e) => e.bundleUrl === bundleUrl,
    );
    return loadPlugin(
      bundleUrl,
      this.cacheFolder,
      this.name,
      this.fetchFn,
      this.bundleCheck(entry, bundleUrl),
      entry?.assets,
    );
  }

  private entryToDescriptor(
    entry: RemoteManifestEntry,
  ): VersionedPluginDescriptor {
    return {
      pluginId: entry.bundleUrl,
      extensionPoints: entry.extensionPoints,
      pluginData: entry.pluginData
        ? new Map(Object.entries(entry.pluginData))
        : undefined,
      scope: entry.scope,
      name: entry.name,
      version: entry.version,
      dependencies: entry.dependencies,
      assets: entry.assets,
    };
  }

  private async *getPluginsAsyncIterable(): AsyncIterable<VersionedPluginDescriptor> {
    const entries = await this.fetchManifest();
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
    const entries = await this.fetchManifest();
    const entry = entries.find((e) => e.bundleUrl === pluginId);
    return entry ? this.entryToDescriptor(entry) : undefined;
  }

  private async *searchAsyncIterable(
    query: Readonly<SearchQuery>,
  ): AsyncIterable<VersionedPluginDescriptor> {
    const entries = await this.fetchManifest();
    const text = query.text?.toLowerCase();
    for (const entry of entries) {
      if (!text) {
        yield this.entryToDescriptor(entry);
        continue;
      }
      const matches =
        entry.name.toLowerCase().includes(text) ||
        (entry.scope?.toLowerCase().includes(text) ?? false) ||
        entry.extensionPoints.some((ep) => ep.toLowerCase().includes(text));
      if (matches) {
        yield this.entryToDescriptor(entry);
      }
    }
  }

  public search(
    query: Readonly<SearchQuery>,
  ): AsyncIterable<Readonly<VersionedPluginDescriptor>> {
    return this.searchAsyncIterable(query);
  }

  private async *scanForExtensionsAsyncIterable(
    extensionPoint: string,
  ): AsyncIterable<ExtensionEntry> {
    const entries = await this.fetchManifest();
    for (const entry of entries) {
      if (!entry.extensionPoints.includes(extensionPoint)) {
        continue;
      }
      const result = await this.loadEntry(entry.bundleUrl);
      if (!result.isValidPlugin || !result.plugin) {
        if (result.error instanceof ProvenanceError) {
          console.warn(result.error.message);
        }
        continue;
      }
      for (let i = 0; i < result.plugin.extensionDescriptors.length; i++) {
        const ed = result.plugin.extensionDescriptors[i]!;
        if (ed.extensionPoint !== extensionPoint) {
          continue;
        }
        yield {
          pluginId: entry.bundleUrl,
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
    const result = await this.loadEntry(extensionEntry.pluginId);
    if (!result.isValidPlugin || !result.plugin) {
      return Promise.reject(
        result.error instanceof ProvenanceError
          ? result.error
          : new Error(`Failed to load plugin from ${extensionEntry.pluginId}`),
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

/**
 * Verifies an attestation document: either a single Sigstore bundle, or an object with an
 * `attestations` array of `{ bundle }` (the GitHub attestations API and npm registry format),
 * in which case any one bundle passing is enough.
 */
function verifyAttestation(
  attestation: unknown,
  digest: { sha256: string; sha512: string },
  policy: ProvenancePolicy,
  verifyBundle: (
    bundle: unknown,
    digest: { sha256: string; sha512: string },
    policy: ProvenancePolicy,
  ) => unknown,
): void {
  const list = (attestation as { attestations?: unknown } | null)?.attestations;
  if (!Array.isArray(list)) {
    verifyBundle(attestation, digest, policy);
    return;
  }
  if (list.length === 0) {
    throw new ProvenanceError(
      "missing-attestation",
      "attestation document lists no attestations",
    );
  }
  let lastError: unknown;
  for (const item of list) {
    try {
      verifyBundle((item as { bundle?: unknown }).bundle, digest, policy);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
