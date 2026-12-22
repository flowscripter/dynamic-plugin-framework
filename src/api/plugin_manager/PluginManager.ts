import type ExtensionInfo from "./ExtensionInfo.ts";

/**
 * Used by a host application to manage discovery of Extensions provided by {@link Plugin} implementations.
 */
export default interface PluginManager {
  /**
   * Scan for Plugins and register their Extensions which implement the specified Extension Point.
   *
   * @param extensionPoint the Extension Point for which to register Extensions
   */
  registerExtensions(extensionPoint: string): Promise<void>;

  /**
   * Scan again for every Extension Point already registered via {@link registerExtensions} and
   * register only Extensions that are not yet known, such as those of a newly installed Plugin.
   *
   * Extensions that are already registered are kept as they are. An upgraded or removed Plugin is
   * not reflected: its module stays in the runtime's import cache and its Extensions stay
   * registered until the process restarts.
   */
  refresh(): Promise<void>;

  /**
   * Return {@link ExtensionInfo} instances for all registered Extensions implementing the specified Extension Point.
   *
   * @param extensionPoint the Extension Point for which to return {@link ExtensionInfo} instances
   *
   * @return array of {@link ExtensionInfo}
   */
  getRegisteredExtensions(
    extensionPoint: string,
  ): Promise<ReadonlyArray<ExtensionInfo>>;

  /**
   * Instantiate a specific Extension.
   *
   * @param extensionHandle the opaque handle for the Extension provided by this Extension Manager instance via
   * {@link ExtensionInfo.extensionHandle}.
   * @param hostData optional data to be passed in to the Extension when instantiating it.
   *
   * @return an Extension instance implementing an Extension Point.
   */
  instantiate(
    extensionHandle: string,
    hostData?: Map<string, string>,
  ): Promise<unknown>;
}
