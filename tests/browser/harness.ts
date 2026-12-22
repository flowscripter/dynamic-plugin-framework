import {
  DefaultPluginManager,
  HttpManifestPluginRepository,
  HttpPluginManager,
  IndexedDbPluginRepository,
  UrlListPluginRepository,
} from "../../index.ts";
import loadPlugin from "../../src/plugin_manager/util/PluginLoader.ts";
import {
  EXTENSION_POINT_1,
  type ExtensionPoint1,
} from "../fixtures/Constants.ts";

function manifestRepository(token: string): HttpManifestPluginRepository {
  return new HttpManifestPluginRepository({
    manifestUrl: `${location.origin}/manifest.json?token=${token}`,
    name: "browser-test",
    cacheFolder: "unused-in-a-browser",
  });
}

function httpPluginManager(token: string): HttpPluginManager {
  return new HttpPluginManager(
    [manifestRepository(token)],
    new IndexedDbPluginRepository(),
  );
}

async function sayHelloAll(
  manager: Pick<
    DefaultPluginManager,
    "registerExtensions" | "getRegisteredExtensions" | "instantiate"
  >,
): Promise<string[]> {
  await manager.registerExtensions(EXTENSION_POINT_1);
  const greetings: string[] = [];
  for (const info of await manager.getRegisteredExtensions(EXTENSION_POINT_1)) {
    const extension = (await manager.instantiate(
      info.extensionHandle,
    )) as ExtensionPoint1;
    greetings.push(extension.sayHello());
  }
  return greetings.sort();
}

const harness = {
  DefaultPluginManager,
  UrlListPluginRepository,
  IndexedDbPluginRepository,
  loadPlugin,
  manifestRepository,
  httpPluginManager,
  sayHelloAll,
};

export type Harness = typeof harness;

declare global {
  interface Window {
    harness: Harness;
  }
}

window.harness = harness;
document.body.dataset.ready = "true";
