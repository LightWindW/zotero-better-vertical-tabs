import { getString } from "../../utils/locale";
import { dispatchVtEvent } from "../core/events";
import { isDarkMode } from "../render/colorUtils";
import { renameIcon, svgElement, trashIcon, yesIcon } from "../ui/iconSvgs";
import {
  closeModal,
  createModalShell,
  getModalThemeColors,
} from "../ui/modalShell";
import { setDialogOpen } from "../sidebar/sidebar";
import {
  deleteSavedCategory,
  loadSavedCategories,
  renameSavedCategory,
  saveSavedCategories,
  SavedCategory,
  SavedCategoryCollection,
} from "./savedCategoryStore";

const OVERLAY_ID = "vt-import-dialog-overlay";
// Cleanup for the inline rename input's document-level mousedown listener: it is
// registered while the user edits a saved category and must be removed even when
// the dialog is closed mid-edit (✕ / Esc / outside click), otherwise the closed
// window's Document is kept alive by the listener.
const inlineEditCleanups = new WeakMap<Document, () => void>();

function getThemeColors(doc: Document) {
  const dark = isDarkMode(doc);
  return {
    ...getModalThemeColors(doc),
    badgeBorder: dark ? "#555" : "#DBDBDB",
    badgeBg: dark ? "#3a3a3a" : "#E4E4E4",
    icon: dark ? "#aaa" : "#6C6C6C",
  };
}

async function refreshList(
  doc: Document,
  listContainer: HTMLElement,
): Promise<void> {
  const collection = await loadSavedCategories();
  renderSavedCategoryList(doc, listContainer, collection);
}

function renderSavedCategoryList(
  doc: Document,
  container: HTMLElement,
  collection: SavedCategoryCollection,
): void {
  container.innerHTML = "";
  const colors = getThemeColors(doc);

  if (collection.categories.length === 0) {
    const empty = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    empty.className = "vt-import-dialog-empty";
    empty.textContent = getString("vertical-tabs-no-saved-categories");
    empty.style.cssText = `
      padding: 24px;
      text-align: center;
      color: ${colors.icon};
      font-size: 13px;
    `;
    container.appendChild(empty);
    return;
  }

  for (const savedCat of collection.categories) {
    const row = createSavedCategoryRow(doc, savedCat);
    container.appendChild(row);
  }
}

function createSavedCategoryRow(
  doc: Document,
  savedCat: SavedCategory,
): HTMLElement {
  const colors = getThemeColors(doc);

  const row = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  row.className = "vt-saved-category-row";
  row.style.cssText = `
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
  `;

  const badge = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  badge.className = "vt-saved-category-badge";
  badge.style.cssText = `
    flex: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border: 1px solid ${colors.badgeBorder};
    border-radius: 6px;
    background: ${colors.badgeBg};
    min-width: 0;
  `;

  const nameSpan = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "span",
  ) as HTMLElement;
  nameSpan.className = "vt-saved-category-name";
  nameSpan.textContent = savedCat.name;
  nameSpan.style.cssText = `
    flex: 1;
    font-size: 13px;
    color: ${colors.text};
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `;
  badge.appendChild(nameSpan);

  const countSpan = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "span",
  ) as HTMLElement;
  countSpan.className = "vt-saved-category-count";
  countSpan.textContent = String(savedCat.itemIds.length);
  countSpan.style.cssText = `
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: ${colors.icon};
    color: ${colors.badgeBg};
    font-size: 11px;
    flex-shrink: 0;
  `;
  badge.appendChild(countSpan);

  row.appendChild(badge);

  const actions = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  actions.className = "vt-saved-category-actions";
  actions.style.cssText = "display: flex; gap: 4px;";

  const actionBtn = (html: string, title: string): HTMLElement => {
    const btn = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "button",
    ) as HTMLElement;
    btn.className = "vt-action-btn";
    btn.title = title;
    const wrapper = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    wrapper.style.color = colors.icon;
    // DOMParser insertion (not innerHTML) — Zotero's sanitizer strips the
    // svg xmlns with a console warning / flattens it without.
    const svgEl = svgElement(doc, html);
    if (svgEl) wrapper.appendChild(svgEl);
    btn.appendChild(wrapper);
    return btn;
  };

  const applyBtn = actionBtn(
    yesIcon(colors.icon),
    getString("vertical-tabs-apply-category"),
  );
  applyBtn.addEventListener("click", () => {
    closeImportDialog(doc);
    dispatchVtEvent(doc, "vertical-tabs:import-category", {
      savedCategoryId: savedCat.id,
    });
  });

  const renameBtn = actionBtn(
    renameIcon(colors.icon),
    getString("vertical-tabs-rename-saved-category"),
  );
  renameBtn.addEventListener("click", () => {
    enableRenameMode(doc, badge, savedCat.id);
  });

  const deleteBtn = actionBtn(
    trashIcon(colors.icon),
    getString("vertical-tabs-delete-saved-category"),
  );
  deleteBtn.addEventListener("click", async () => {
    const collection = await loadSavedCategories();
    const newCollection = deleteSavedCategory(collection, savedCat.id);
    await saveSavedCategories(newCollection);

    const rowHeight = row.offsetHeight;
    row.style.maxHeight = `${rowHeight}px`;
    row.style.overflow = "hidden";
    doc.defaultView?.requestAnimationFrame(() => {
      row.classList.add("vt-saved-category-row-removing");
    });

    row.addEventListener(
      "transitionend",
      (e: TransitionEvent) => {
        if (e.propertyName !== "max-height") return;
        const listContainer = doc.querySelector(
          ".vt-import-dialog-list",
        ) as HTMLElement | null;
        if (listContainer) {
          void refreshList(doc, listContainer);
        }
      },
      { once: true },
    );
  });

  actions.appendChild(applyBtn);
  actions.appendChild(renameBtn);
  actions.appendChild(deleteBtn);
  row.appendChild(actions);

  return row;
}

function enableRenameMode(
  doc: Document,
  badgeEl: HTMLElement,
  savedCategoryId: string,
): void {
  const nameSpan = badgeEl.querySelector(
    ".vt-saved-category-name",
  ) as HTMLElement | null;
  if (!nameSpan) return;

  const currentName = nameSpan.textContent || "";
  const countSpan = badgeEl.querySelector(
    ".vt-saved-category-count",
  ) as HTMLElement | null;

  const input = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "input",
  ) as HTMLInputElement;
  input.type = "text";
  input.value = currentName;
  input.style.cssText = `
    flex: 1;
    border: none;
    outline: none;
    background: transparent;
    font-size: 13px;
    font-family: inherit;
    color: inherit;
    padding: 0;
    margin: 0;
    min-width: 0;
  `;

  nameSpan.replaceWith(input);
  input.focus();
  input.select();

  const finish = async () => {
    const newName = input.value.trim();
    if (newName && newName !== currentName) {
      const collection = await loadSavedCategories();
      const newCollection = renameSavedCategory(
        collection,
        savedCategoryId,
        newName,
      );
      await saveSavedCategories(newCollection);
    }
    const newSpan = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    newSpan.className = "vt-saved-category-name";
    newSpan.textContent = newName || currentName;
    newSpan.style.cssText = nameSpan.style.cssText;
    input.replaceWith(newSpan);
    if (countSpan) {
      badgeEl.appendChild(countSpan);
    }
    detachOutside();
  };

  const onClickOutside = (e: MouseEvent) => {
    if (!input.contains(e.target as Node)) {
      void finish();
    }
  };

  // Single place that removes both the listener and its registry entry, so the
  // dialog close path can call the same cleanup.
  const detachOutside = (): void => {
    doc.removeEventListener("mousedown", onClickOutside, true);
    inlineEditCleanups.delete(doc);
  };

  input.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void finish();
    } else if (e.key === "Escape") {
      e.preventDefault();
      const newSpan = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span",
      ) as HTMLElement;
      newSpan.className = "vt-saved-category-name";
      newSpan.textContent = currentName;
      newSpan.style.cssText = nameSpan.style.cssText;
      input.replaceWith(newSpan);
      if (countSpan) {
        badgeEl.appendChild(countSpan);
      }
      detachOutside();
    }
  });

  setTimeout(() => {
    // The dialog may have been closed while this 0ms task was pending; never
    // register a document listener for an already removed dialog.
    if (!doc.getElementById(OVERLAY_ID)) return;
    doc.addEventListener("mousedown", onClickOutside, true);
    inlineEditCleanups.set(doc, detachOutside);
  }, 0);
}

export function closeImportDialog(doc: Document): void {
  const overlay = doc.getElementById(OVERLAY_ID) as HTMLElement | null;
  if (!overlay) return;
  // Drop a pending inline-rename listener before the overlay starts leaving
  // (the input is about to be removed and the listener would outlive the
  // dialog) and once more after it is gone, for the 0ms registration window.
  const detachInlineEdit = (): void => {
    inlineEditCleanups.get(doc)?.();
  };
  closeModal({
    doc,
    overlay,
    id: OVERLAY_ID,
    onClosed: detachInlineEdit,
    onDone: detachInlineEdit,
  });
}

export async function showImportCategoryDialog(doc: Document): Promise<void> {
  closeImportDialog(doc);
  setDialogOpen(doc, true);

  const collection = await loadSavedCategories();
  const shell = createModalShell(doc, {
    id: OVERLAY_ID,
    className: "vt-import-dialog",
    label: getString("vertical-tabs-import-dialog-title"),
    headerClassName: "vt-import-dialog-header",
    // The import dialog has no ✕ button: backdrop click is its only pointer
    // close path (Esc inside the rename input is handled separately).
    showCloseButton: false,
    contentClassName: "vt-import-dialog-list",
    contentCss: `
      padding: 8px 0;
      overflow-y: auto;
      flex: 1;
    `,
    onRequestClose: () => closeImportDialog(doc),
  });

  renderSavedCategoryList(doc, shell.content, collection);
  doc.documentElement?.appendChild(shell.overlay);
}
