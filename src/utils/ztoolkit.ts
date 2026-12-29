import { ZoteroToolkit } from "zotero-plugin-toolkit/ztoolkit";
import { config } from "../../package.json";

export { createZToolkit };

function createZToolkit() {
  const _ztoolkit = new ZoteroToolkit();
  initZToolkit(_ztoolkit);
  return _ztoolkit;
}

function initZToolkit(_ztoolkit: ReturnType<typeof createZToolkit>) {
  const env = __env__;
  _ztoolkit.basicOptions.log.prefix = `[${config.addonName}]`;
  _ztoolkit.basicOptions.log.disableConsole = env === "production";
  // Element spec/DOM logging is pure console noise for this plugin (every
  // createElement call dumps the spec object and the created node) — always
  // off, including development builds.
  _ztoolkit.UI.basicOptions.ui.enableElementJSONLog = false;
  _ztoolkit.UI.basicOptions.ui.enableElementDOMLog = false;
  // Never let ztoolkit keep a global registry of created DOM elements to
  // .remove() on unregisterAll(): the toolkit instance is shared across all
  // main windows, so calling unregisterAll() when one window closes used to
  // wipe out the other windows' sidebars (created via UI.createElement).
  // Element lifetimes are managed per-window by destroySidebar()/teardown.
  _ztoolkit.UI.basicOptions.ui.enableElementRecord = false;
  // Getting basicOptions.debug will load global modules like the debug bridge.
  // since we want to deprecate it, should avoid using it unless necessary.
  // _ztoolkit.basicOptions.debug.disableDebugBridgePassword =
  //   __env__ === "development";
  _ztoolkit.basicOptions.api.pluginID = config.addonID;
  _ztoolkit.ProgressWindow.setIconURI(
    "default",
    `chrome://${config.addonRef}/content/icons/favicon.png`,
  );
}
