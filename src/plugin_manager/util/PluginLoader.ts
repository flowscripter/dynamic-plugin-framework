import { builtinModules } from "node:module";
import { mkdir } from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import type Plugin from "../../api/plugin/Plugin.ts";
import type FetchInterface from "../../api/fetch/FetchInterface.ts";
import { isBunRuntime } from "../../shared/Runtime.ts";
import semver from "semver";
import {
  getSharedModule,
  isSharedModuleRegistered,
} from "../../shared/SharedModules.ts";
import ProvenanceError from "../provenance/ProvenanceError.ts";

/**
 * Result of a {@link loadPlugin} invocation.
 */
export interface PluginLoadResult {
  /**
   * `true` if the module at the specified URL is a valid {@link Plugin} implementation.
   */
  isValidPlugin: boolean;

  /**
   * Populated with the {@link Plugin} object if {@link PluginLoadResult.isValidPlugin} is `true`
   */
  plugin: Plugin | undefined;

  /**
   * Populated if {@link PluginLoadResult.isValidPlugin} is `false`
   */
  error?: Error;
}

/**
 * Checks a remote plugin bundle, or one of its assets, before the bundle is imported.
 *
 * Called with the bytes of a freshly downloaded file before it is written to the cache folder
 * (`cached` is `false`), and with the bytes of an already cached file before each import
 * (`cached` is `true`). `asset` is the asset path for an asset and `undefined` for the bundle.
 * Throwing refuses the plugin.
 */
export type BundleCheck = (
  data: Uint8Array,
  localPath: string,
  cached: boolean,
  asset?: string,
) => Promise<void>;

const ASSET_SEGMENT = /^[A-Za-z0-9._~@+-]+$/;

/**
 * Validates the asset paths of a plugin and splits each into its path segments.
 *
 * An asset path is relative to the bundle and uses `/` as separator. Each segment may only use
 * letters, digits and `._~@+-`, and may not be `.` or `..`, so absolute paths, URLs, query strings,
 * percent-encoding and paths leaving the bundle's folder are rejected.
 *
 * @throws if an asset path is invalid.
 */
export function splitAssetPaths(
  assets: ReadonlyArray<string>,
): Array<{ asset: string; segments: string[] }> {
  return assets.map((asset) => {
    const segments = typeof asset === "string" ? asset.split("/") : [];
    if (
      segments.length === 0 ||
      segments.some((s) => s === "." || s === ".." || !ASSET_SEGMENT.test(s))
    ) {
      throw new Error(`Invalid plugin asset path '${String(asset)}'`);
    }
    return { asset, segments };
  });
}

/**
 * Downloads a file, failing on an HTTP error status.
 */
export async function fetchBytes(
  url: string,
  fetchFn: FetchInterface["fetch"],
): Promise<Uint8Array> {
  const response = await fetchFn(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${url}: ${response.status} ${response.statusText}`,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function getLocalAssets(
  remoteUrl: string,
  localPluginPath: string,
  assets: ReadonlyArray<string>,
  fetchFn: FetchInterface["fetch"],
  check?: BundleCheck,
) {
  for (const { asset, segments } of splitAssetPaths(assets)) {
    const localPath = path.join(path.dirname(localPluginPath), ...segments);
    const file = Bun.file(localPath);
    if (await file.exists()) {
      if (check !== undefined) {
        await check(await file.bytes(), localPath, true, asset);
      }
      continue;
    }
    const assetUrl = new URL(asset, remoteUrl).href;
    let data: Uint8Array;
    try {
      data = await fetchBytes(assetUrl, fetchFn);
    } catch (err) {
      if (check === undefined) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new ProvenanceError(
        "fetch-failure",
        `Failed to fetch plugin asset: ${message}`,
        { cause: err },
      );
    }
    if (check !== undefined) {
      await check(data, localPath, false, asset);
    }
    await mkdir(path.dirname(localPath), { recursive: true });
    await Bun.write(file, data);
  }
}

async function getLocalUrl(
  remoteUrl: string,
  cacheFolder: string,
  repoName: string,
  fetchFn: FetchInterface["fetch"],
  check?: BundleCheck,
  assets?: ReadonlyArray<string>,
) {
  const url = new URL(remoteUrl);
  const urlPath = url.pathname;

  const localPluginPath = path.join(cacheFolder, repoName, urlPath);
  if (assets !== undefined && assets.length > 0) {
    await getLocalAssets(remoteUrl, localPluginPath, assets, fetchFn, check);
  }
  const installePluginFile = Bun.file(localPluginPath);
  const exists = await installePluginFile.exists();

  if (exists) {
    if (check !== undefined) {
      await check(await installePluginFile.bytes(), localPluginPath, true);
    }
    return localPluginPath;
  }

  await mkdir(path.dirname(localPluginPath), { recursive: true });

  const result = await fetchFn(remoteUrl);

  if (check !== undefined) {
    if (!result.ok) {
      throw new ProvenanceError(
        "fetch-failure",
        `Failed to fetch plugin bundle from ${remoteUrl}: ${result.status} ${result.statusText}`,
      );
    }
    const data = new Uint8Array(await result.arrayBuffer());
    await check(data, localPluginPath, false);
    await Bun.write(installePluginFile, data);
    return localPluginPath;
  }

  await Bun.write(installePluginFile, result);

  return localPluginPath;
}

function isRemoteUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://");
}

const BUILTIN_SPECIFIERS = new Set(builtinModules);

function isBareSpecifier(specifier: string): boolean {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.includes(":")
  ) {
    return false;
  }
  return specifier !== "bun" && !BUILTIN_SPECIFIERS.has(specifier);
}

/**
 * @returns the first bare import in the source which is neither a builtin nor registered as a shared module.
 * @throws if the source cannot be scanned.
 */
function findUnprovidedImport(source: string): string | undefined {
  const imports = new Bun.Transpiler({ loader: "js" }).scanImports(source);
  for (const { path: specifier, kind } of imports) {
    if (
      kind !== "internal" &&
      isBareSpecifier(specifier) &&
      !isSharedModuleRegistered(specifier)
    ) {
      return specifier;
    }
  }
  return undefined;
}

function checkSharedModules(url: string, plugin: Plugin): Error | undefined {
  const sharedModules = plugin.sharedModules;
  if (sharedModules === undefined) {
    return undefined;
  }
  for (const [specifier, range] of Object.entries(sharedModules)) {
    const shared = getSharedModule(specifier);
    if (shared === undefined) {
      return new Error(
        `Plugin from ${url} requires shared module '${specifier}' which is not provided by the host`,
      );
    }
    if (semver.validRange(range) === null) {
      return new Error(
        `Plugin from ${url} declares invalid version range '${range}' for shared module '${specifier}'`,
      );
    }
    if (shared.version === undefined) {
      console.warn(
        `Host provides shared module '${specifier}' without a version; cannot check range '${range}' required by plugin from ${url}`,
      );
      continue;
    }
    if (!semver.satisfies(shared.version, range, { includePrerelease: true })) {
      return new Error(
        `Plugin from ${url} requires '${specifier}' ${range} but host provides ${shared.version}`,
      );
    }
  }
  return undefined;
}

/**
 * Utility function to import a specified module and validate it is a {@link Plugin} implementation.
 *
 * If the URL specified is http(s):// the remote item is fetched into the cache folder and the cached file is
 * imported i.e. a local dynamic import is performed. This is because the Bun runtime does not support importing
 * remote modules directly as per https://github.com/oven-sh/bun/issues/38
 *
 * Before a fetched file is imported its imports are scanned. If it has a bare import which is neither a
 * builtin nor registered via `registerSharedModules` the plugin is rejected, so that the runtime never attempts
 * to resolve (or auto-install) the package itself.
 *
 * If the loaded {@link Plugin} declares {@link Plugin.sharedModules} each entry is checked against the modules
 * the host has registered.
 *
 * Under a runtime without `Bun` (e.g. a browser) the URL is imported directly and no scanning is performed;
 * shared modules are expected to be supplied by an import map.
 *
 * If `assets` is given for an http(s):// URL under Bun, each asset (a path relative to the bundle, see
 * {@link splitAssetPaths}) is downloaded from beside the remote bundle to beside the cached bundle before the
 * bundle is imported, so the plugin can load it relative to `import.meta.url`. An asset already cached is not
 * downloaded again. Otherwise `assets` is ignored: a browser imports the bundle from its URL, so its assets
 * resolve beside it.
 *
 * If `check` is given, a remote bundle and each of its assets are passed to it before the bundle is imported,
 * and the plugin is refused if it throws. Under a runtime without `Bun` a plugin with a `check` is refused, as
 * the bundle can't be checked before the browser imports it.
 *
 * @param url the URL of the module to import.
 */
export default async function loadPlugin(
  url: string,
  cacheFolder: string = path.join(os.homedir(), ".flowscripter", "plugin"),
  repoName: string = "default",
  fetchFn: FetchInterface["fetch"] = fetch,
  check?: BundleCheck,
  assets?: ReadonlyArray<string>,
): Promise<Readonly<PluginLoadResult>> {
  const result: PluginLoadResult = {
    isValidPlugin: false,
    plugin: undefined,
    error: undefined,
  };

  if (check !== undefined && !isBunRuntime()) {
    result.error = new ProvenanceError(
      "unsupported-runtime",
      `Plugin from ${url} refused: provenance verification isn't supported in the browser`,
    );
    return result;
  }

  let module;

  try {
    if (!isBunRuntime()) {
      module = await import(url);
    } else if (isRemoteUrl(url)) {
      const localUrl = await getLocalUrl(
        url,
        cacheFolder,
        repoName,
        fetchFn,
        check,
        assets,
      );
      const unprovided = findUnprovidedImport(await Bun.file(localUrl).text());
      if (unprovided !== undefined) {
        result.error = new Error(
          `Plugin from ${url} imports '${unprovided}' which is not provided by the host (register it with registerSharedModules)`,
        );
        return result;
      }
      module = await import(localUrl);
    } else if (check !== undefined) {
      result.error = new ProvenanceError(
        "unsupported-runtime",
        `Plugin from ${url} refused: provenance verification needs an http(s) bundle URL`,
      );
      return result;
    } else {
      module = await import(url);
    }
  } catch (err) {
    result.error = err as Error;
    if (!isBunRuntime()) {
      const message = err instanceof Error ? err.message : String(err);
      result.error = new Error(
        `Failed to import plugin from ${url}: ${message} (check that the URL serves the bundle and that each bare import of the plugin is in the import map of the host)`,
        { cause: err },
      );
    }
    return result;
  }

  const potentialPlugin = module.default;

  // check the assumed Plugin has an array of extension descriptors
  if (!Array.isArray(potentialPlugin.extensionDescriptors)) {
    result.error = new Error(
      `Plugin from ${url} does not provide an extensionDescriptors array`,
    );
    return result;
  }

  // At this point assume it is a valid plugin and then disprove this
  result.isValidPlugin = true;

  for (const potentialExtensionDescriptor of potentialPlugin.extensionDescriptors) {
    // check for valid {@link ExtensionDescriptor.extensionPoint}
    if (
      potentialExtensionDescriptor.extensionPoint === undefined ||
      (!(
        (potentialExtensionDescriptor.extensionPoint as unknown) instanceof
        String
      ) &&
        typeof potentialExtensionDescriptor.extensionPoint !== "string")
    ) {
      result.isValidPlugin = false;
      result.error = new Error(
        `Plugin from ${url} does not provide an extensionPoint string in one of the extensionDescriptors`,
      );
      return result;
    }
    // check for valid {@link ExtensionDescriptor.factory.create function}
    if (
      potentialExtensionDescriptor.factory === undefined ||
      potentialExtensionDescriptor.factory.create === undefined ||
      !(
        (potentialExtensionDescriptor.factory.create as unknown) instanceof
        Function
      )
    ) {
      result.isValidPlugin = false;
      result.error = new Error(
        `Plugin from ${url} does not provide a factory with a create function in one of the extensionDescriptors`,
      );
      return result;
    }
  }

  const sharedModulesError = checkSharedModules(url, potentialPlugin);
  if (sharedModulesError !== undefined) {
    result.isValidPlugin = false;
    result.error = sharedModulesError;
    return result;
  }

  result.plugin = potentialPlugin;
  return result;
}
