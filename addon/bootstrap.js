/**
 * Most of this code is from Zotero team's official Make It Red example[1]
 * or the Zotero 7 documentation[2].
 * [1] https://github.com/zotero/make-it-red
 * [2] https://www.zotero.org/support/dev/zotero_7_for_developers
 */

var chromeHandle;

/**
 * Synchronous pre-hide of the native tab strip before loading the bundled
 * plugin script. Used on startup and main-window load so a hot reload at
 * Zotero startup never shows the native horizontal tab strip while the
 * plugin bundle/init is still loading. The TypeScript side remembers to
 * restore the original display value (never this temporary "none").
 */
function hideNativeTabBarEarly(win) {
  try {
    var prefix = "extensions.zotero.better-vertical-tabs.";
    if (!Services.prefs.getBoolPref(prefix + "verticalTabs.enabled", true)) {
      return;
    }
    if (
      !Services.prefs.getBoolPref(
        prefix + "verticalTabs.nativeTabBarHidden",
        true,
      )
    ) {
      return;
    }
    var doc = win.document;
    var ids = ["zotero-title-bar", "tab-bar-container"];
    for (var i = 0; i < ids.length; i++) {
      var el = doc.getElementById(ids[i]);
      if (el) el.style.setProperty("display", "none", "important");
    }
  } catch (e) {
    // Best-effort early hide; plugin init repeats it synchronously.
  }
}

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  try {
    var mainWindows = Zotero.getMainWindows();
    for (var i = 0; i < mainWindows.length; i++) {
      hideNativeTabBarEarly(mainWindows[i]);
    }
  } catch (e) {
    // Best-effort early hide; plugin init repeats it synchronously.
  }

  var aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "__addonRef__", rootURI + "content/"],
  ]);

  /**
   * Global variables for plugin code.
   * The `_globalThis` is the global root variable of the plugin sandbox environment
   * and all child variables assigned to it is globally accessible.
   * See `src/index.ts` for details.
   */
  const ctx = { rootURI };
  ctx._globalThis = ctx;

  Services.scriptloader.loadSubScript(
    `${rootURI}/content/scripts/__addonRef__.js`,
    ctx,
  );
  await Zotero["__addonInstance__"].hooks.onStartup();
}

async function onMainWindowLoad({ window }, reason) {
  hideNativeTabBarEarly(window);
  await Zotero["__addonInstance__"]?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }, reason) {
  await Zotero["__addonInstance__"]?.hooks.onMainWindowUnload(window);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  if (reason === APP_SHUTDOWN) {
    return;
  }

  await Zotero["__addonInstance__"]?.hooks.onShutdown();

  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

async function uninstall(data, reason) {}
