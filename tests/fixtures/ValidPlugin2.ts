import type Plugin from "../../src/api/plugin/Plugin.ts";
import type ExtensionDescriptor from "../../src/api/plugin/ExtensionDescriptor.ts";
import type ExtensionFactory from "../../src/api/plugin/ExtensionFactory.ts";
import { EXTENSION_POINT_1, type ExtensionPoint1 } from "./Constants.ts";

const extension2: ExtensionPoint1 = {
  sayHello: () => {
    return "hello again";
  },
};

const extensionFactory2: ExtensionFactory = {
  create: () => {
    return Promise.resolve(extension2);
  },
};

export const extensionDescriptor2: ExtensionDescriptor = {
  extensionPoint: EXTENSION_POINT_1,

  factory: extensionFactory2,

  extensionData: new Map([["foo", "bar"]]),
};

const plugin2: Plugin = {
  pluginData: new Map([["foo", "bar"]]),

  extensionDescriptors: [extensionDescriptor2],
};

export default plugin2;
