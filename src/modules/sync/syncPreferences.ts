import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { getPref, setPref } from "../../utils/prefs";
import {
  mergeSyncDocuments,
  parseSyncDocument,
  type SyncDocument,
} from "./syncModel";

const DEFAULT_SYNC_DIRECTORY_NAME = "BetterVerticalTabsSync";
const DEFAULT_SYNC_FILE_NAME = "BVT-vertical-tabs-sync.json";
const LEGACY_SYNC_FILE_NAME = DEFAULT_SYNC_FILE_NAME;
let defaultLocationMigration: Promise<void> | null = null;

export function isSyncEnabled(): boolean {
  return getPref("verticalTabs.syncEnabled") ?? false;
}

export function isSyncIconVisible(): boolean {
  return isSyncEnabled() || !getPref("verticalTabs.syncIconHidden");
}

export function refreshSyncIconVisibility(): void {
  for (const win of Zotero.getMainWindows()) {
    const button = win.document.querySelector<HTMLElement>(
      ".vertical-tabs-sync-btn",
    );
    if (button) {
      const visible = isSyncIconVisible();
      button.classList.toggle("vertical-tabs-sync-btn-hidden", !visible);
      button.setAttribute("aria-hidden", String(!visible));
      button.tabIndex = visible ? 0 : -1;
    }
  }
}

export function shouldSyncUncategorized(): boolean {
  return getPref("verticalTabs.syncUncategorized") ?? true;
}

export function shouldSyncSavedCategories(): boolean {
  return getPref("verticalTabs.syncSavedCategories") ?? true;
}

export function getSyncFilePath(): string {
  return (
    getPref("verticalTabs.syncPath") ||
    PathUtils.join(
      getDocumentsDirectory(),
      DEFAULT_SYNC_DIRECTORY_NAME,
      DEFAULT_SYNC_FILE_NAME,
    )
  );
}

export function getSyncStorageDirectory(filePath = getSyncFilePath()): string {
  return PathUtils.parent(filePath) ?? filePath;
}

export function getSyncFiguresDirectory(filePath = getSyncFilePath()): string {
  return PathUtils.join(
    PathUtils.parent(filePath) ?? filePath,
    "Tab preview figs",
  );
}

export function migrateDefaultSyncLocation(): Promise<void> {
  if (getPref("verticalTabs.syncPath")) return Promise.resolve();
  if (defaultLocationMigration) return defaultLocationMigration;

  const migration = migrateDefaultSyncLocationImpl();
  defaultLocationMigration = migration.finally(() => {
    defaultLocationMigration = null;
  });
  return defaultLocationMigration;
}

async function migrateDefaultSyncLocationImpl(): Promise<void> {
  const documents = getDocumentsDirectory();
  const legacyFilePath = PathUtils.join(documents, LEGACY_SYNC_FILE_NAME);
  const currentFilePath = getSyncFilePath();
  const legacyFiguresDirectory = PathUtils.join(documents, "Tab preview figs");
  const currentFiguresDirectory = getSyncFiguresDirectory(currentFilePath);
  const hasLegacyFile = await IOUtils.exists(legacyFilePath);
  const hasLegacyFigures = await IOUtils.exists(legacyFiguresDirectory);
  if (!hasLegacyFile && !hasLegacyFigures) return;

  await IOUtils.makeDirectory(getSyncStorageDirectory(currentFilePath), {
    createAncestors: true,
    ignoreExisting: true,
  });

  let migratedDocument: SyncDocument | null = null;
  if (hasLegacyFile) {
    const legacyDocument = await readSyncDocument(legacyFilePath);
    const currentExists = await IOUtils.exists(currentFilePath);
    if (!currentExists) {
      await IOUtils.move(legacyFilePath, currentFilePath);
      migratedDocument = legacyDocument;
    } else {
      const currentDocument = await readSyncDocument(currentFilePath);
      if (legacyDocument && currentDocument) {
        const merged = mergeSyncDocuments(legacyDocument, currentDocument, {
          now: Date.now(),
        });
        migratedDocument = { ...merged, updatedAt: Date.now() };
        await IOUtils.writeUTF8(
          currentFilePath,
          JSON.stringify(migratedDocument),
          { tmpPath: `${currentFilePath}.migration.tmp`, flush: true },
        );
        await IOUtils.remove(legacyFilePath);
      } else if (legacyDocument && !currentDocument) {
        const backupPath = `${currentFilePath}.migration-backup-${Date.now()}`;
        await IOUtils.move(currentFilePath, backupPath);
        await IOUtils.move(legacyFilePath, currentFilePath);
        migratedDocument = legacyDocument;
        ztoolkit.log(
          "Preserved an invalid default sync file during migration:",
          backupPath,
        );
      } else if (currentDocument) {
        migratedDocument = currentDocument;
      }
    }
  } else if (await IOUtils.exists(currentFilePath)) {
    migratedDocument = await readSyncDocument(currentFilePath);
  }

  if (hasLegacyFigures) {
    await migrateFigureDirectory(
      legacyFiguresDirectory,
      currentFiguresDirectory,
      migratedDocument,
    );
  }
}

async function readSyncDocument(path: string): Promise<SyncDocument | null> {
  try {
    return parseSyncDocument(JSON.parse(await IOUtils.readUTF8(path)));
  } catch (error) {
    ztoolkit.log(
      "Failed to read a sync document during migration:",
      path,
      error,
    );
    return null;
  }
}

async function migrateFigureDirectory(
  sourceDirectory: string,
  targetDirectory: string,
  document: SyncDocument | null,
): Promise<void> {
  if (!(await IOUtils.exists(targetDirectory))) {
    await IOUtils.makeDirectory(PathUtils.parent(targetDirectory)!, {
      createAncestors: true,
      ignoreExisting: true,
    });
    await IOUtils.move(sourceDirectory, targetDirectory);
    return;
  }

  const expectedDigests = new Map(
    (document?.figures ?? [])
      .filter((record) => !record.deleted && record.sha256)
      .map((record) => [`${record.itemId}.png`, record.sha256!]),
  );
  for (const sourcePath of await IOUtils.getChildren(sourceDirectory)) {
    const fileName = PathUtils.filename(sourcePath);
    const targetPath = PathUtils.join(targetDirectory, fileName);
    if (!(await IOUtils.exists(targetPath))) {
      await IOUtils.move(sourcePath, targetPath);
      continue;
    }

    const expectedDigest = expectedDigests.get(fileName);
    try {
      const [sourceDigest, targetDigest] = await Promise.all([
        IOUtils.computeHexDigest(sourcePath, "sha256"),
        IOUtils.computeHexDigest(targetPath, "sha256"),
      ]);
      if (expectedDigest && sourceDigest === expectedDigest) {
        if (targetDigest !== expectedDigest) {
          const tempPath = `${targetPath}.migration.tmp`;
          await IOUtils.write(tempPath, await IOUtils.read(sourcePath), {
            flush: true,
          });
          await IOUtils.move(tempPath, targetPath);
        }
        await IOUtils.remove(sourcePath);
      } else if (sourceDigest === targetDigest) {
        await IOUtils.remove(sourcePath);
      }
    } catch (error) {
      ztoolkit.log("Failed to merge a preview image during migration:", error);
    }
  }

  if ((await IOUtils.getChildren(sourceDirectory)).length === 0) {
    await IOUtils.remove(sourceDirectory);
  }
}

function getDocumentsDirectory(): string {
  const components = (globalThis as any).Components;
  const interfaces = components.interfaces;
  return components.classes["@mozilla.org/file/directory_service;1"]
    .getService(interfaces.nsIProperties)
    .get("Docs", interfaces.nsIFile).path;
}

export async function chooseSyncFolderPath(
  win: Window,
): Promise<string | null> {
  const components = (globalThis as any).Components;
  const interfaces = components.interfaces;
  const picker = components.classes["@mozilla.org/filepicker;1"].createInstance(
    interfaces.nsIFilePicker,
  ) as any;
  const currentPath = getSyncFilePath();
  const currentDirectory = getSyncStorageDirectory(currentPath);
  await IOUtils.makeDirectory(currentDirectory, {
    createAncestors: true,
    ignoreExisting: true,
  });
  const directory = components.classes[
    "@mozilla.org/file/local;1"
  ].createInstance(interfaces.nsIFile) as any;
  directory.initWithPath(
    PathUtils.parent(currentDirectory) || getDocumentsDirectory(),
  );

  picker.init(
    (win as any).browsingContext,
    getString("pref-vertical-tabs-sync-path-picker"),
    interfaces.nsIFilePicker.modeGetFolder,
  );
  picker.displayDirectory = directory;

  return new Promise((resolve) => {
    picker.open({
      done: (result: number) => {
        if (result === interfaces.nsIFilePicker.returnCancel) {
          resolve(null);
          return;
        }
        resolve(picker.file?.path ?? null);
      },
    });
  });
}

export function initSyncPreferencesUI(win: Window): void {
  const doc = win.document;
  const enabled = doc.getElementById(
    `zotero-prefpane-${config.addonRef}-sync-enabled`,
  ) as XUL.Checkbox | null;
  const options = doc.getElementById(
    `${config.addonRef}-sync-options`,
  ) as HTMLElement | null;
  const syncHint = doc.getElementById(
    `${config.addonRef}-sync-hint`,
  ) as HTMLElement | null;
  const pathLabel = doc.getElementById(
    `${config.addonRef}-sync-path-label`,
  ) as HTMLElement | null;
  const pathButton = doc.getElementById(
    `${config.addonRef}-sync-path-button`,
  ) as HTMLButtonElement | null;

  const updateVisibility = () => {
    const isEnabled = getPref("verticalTabs.syncEnabled") ?? false;
    if (enabled) enabled.checked = isEnabled;
    if (options) options.hidden = !isEnabled;
    if (syncHint) {
      syncHint.textContent = getString(
        isEnabled
          ? "pref-vertical-tabs-sync-enabled-hint"
          : "pref-vertical-tabs-sync-disabled-hint",
      );
    }
  };
  if (enabled) {
    updateVisibility();
    enabled.addEventListener("command", () => {
      const isEnabled = enabled.checked;
      setPref("verticalTabs.syncEnabled", isEnabled);
      if (options) options.hidden = !isEnabled;
      if (syncHint) {
        syncHint.textContent = getString(
          isEnabled
            ? "pref-vertical-tabs-sync-enabled-hint"
            : "pref-vertical-tabs-sync-disabled-hint",
        );
      }
    });
  }

  const updatePathLabel = () => {
    if (pathLabel) {
      pathLabel.textContent =
        PathUtils.parent(getSyncStorageDirectory()) ??
        getSyncStorageDirectory();
    }
  };
  updatePathLabel();
  void migrateDefaultSyncLocation()
    .then(updatePathLabel)
    .catch((error) => ztoolkit.log("Failed to migrate sync location:", error));

  pathButton?.addEventListener("click", async () => {
    const selectedDirectory = await chooseSyncFolderPath(win);
    if (!selectedDirectory) return;
    const selectedPath = PathUtils.join(
      selectedDirectory,
      DEFAULT_SYNC_DIRECTORY_NAME,
      DEFAULT_SYNC_FILE_NAME,
    );
    const previousPath = getSyncFilePath();
    try {
      await moveSyncStorage(previousPath, selectedPath);
      setPref("verticalTabs.syncPath", selectedPath);
      updatePathLabel();
    } catch (error) {
      ztoolkit.log("Failed to move sync storage:", error);
    }
  });
}

/** Move the complete sync directory when the configured file location changes. */
async function moveSyncStorage(
  sourceFilePath: string,
  targetFilePath: string,
): Promise<void> {
  const sourceDirectory = getSyncStorageDirectory(sourceFilePath);
  const targetDirectory = getSyncStorageDirectory(targetFilePath);
  if (sourceDirectory === targetDirectory) {
    if (
      sourceFilePath !== targetFilePath &&
      (await IOUtils.exists(sourceFilePath)) &&
      !(await IOUtils.exists(targetFilePath))
    ) {
      await IOUtils.move(sourceFilePath, targetFilePath);
    }
    return;
  }

  if (!(await IOUtils.exists(sourceDirectory))) return;
  await IOUtils.makeDirectory(targetDirectory, {
    createAncestors: true,
    ignoreExisting: true,
  });

  const sourceDocument = await readSyncDocument(sourceFilePath);
  const targetExists = await IOUtils.exists(targetFilePath);
  if (await IOUtils.exists(sourceFilePath)) {
    if (!targetExists) {
      await IOUtils.move(sourceFilePath, targetFilePath);
    } else {
      const targetDocument = await readSyncDocument(targetFilePath);
      if (sourceDocument && targetDocument) {
        const merged = mergeSyncDocuments(sourceDocument, targetDocument, {
          now: Date.now(),
        });
        await IOUtils.writeUTF8(targetFilePath, JSON.stringify(merged), {
          tmpPath: `${targetFilePath}.move.tmp`,
          flush: true,
        });
        await IOUtils.remove(sourceFilePath);
      } else if (sourceDocument && !targetDocument) {
        await IOUtils.move(
          targetFilePath,
          `${targetFilePath}.move-backup-${Date.now()}`,
        );
        await IOUtils.move(sourceFilePath, targetFilePath);
      }
    }
  }

  const sourceFigures = getSyncFiguresDirectory(sourceFilePath);
  const targetFigures = getSyncFiguresDirectory(targetFilePath);
  if (await IOUtils.exists(sourceFigures)) {
    await migrateFigureDirectory(sourceFigures, targetFigures, sourceDocument);
  }

  // Preserve any future sidecar files in the sync directory as well.
  for (const child of await IOUtils.getChildren(sourceDirectory)) {
    if (child === sourceFilePath || child === sourceFigures) continue;
    const targetChild = PathUtils.join(
      targetDirectory,
      PathUtils.filename(child),
    );
    if (!(await IOUtils.exists(targetChild))) {
      await IOUtils.move(child, targetChild);
    }
  }

  if ((await IOUtils.getChildren(sourceDirectory)).length === 0) {
    await IOUtils.remove(sourceDirectory);
  }
}
