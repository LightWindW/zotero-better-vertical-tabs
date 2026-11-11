/**
 * Per-document sidebar UI state and timer helpers.
 *
 * Extracted from `sidebar.ts` during the wave-4 monolith split. This module
 * owns only the Document expando (`DocState`) plus the lightweight get/set and
 * timer helpers around it — no sidebar DOM creation and no collapse/expand
 * orchestration — so `sidebar.ts` can import it without a module cycle.
 *
 * State fields, reset timing and timer semantics are unchanged from the
 * original in-file implementation.
 */
import { config } from "../../../package.json";

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface DocState {
  hoverTimer: TimerHandle | null;
  leaveTimer: TimerHandle | null;
  edgeGraceTimer: TimerHandle | null;
  expanded: boolean;
  contextMenuOpen: boolean;
  releaseContextMenuOnSidebarEnter: boolean;
  searchFocused: boolean;
  waitMouseMoveAfterInput: boolean;
  dialogOpen: boolean;
  inputPositionCleanup: (() => void) | null;
  widthObserverCleanup: (() => void) | null;
  searchDebounceTimer: TimerHandle | null;
  menuToken: object | null;
  pinAnimRaf: number | null;
  wrapperAnimRaf: number | null;
  expandAnimationToken: object | null;
  resizing: boolean;
  suppressResizeClick: boolean;
  /** Document-level listeners registered by createSidebar (removed on destroy). */
  docSearchBlurHandler: ((e: MouseEvent) => void) | null;
  docEdgeGraceMoveHandler: ((e: MouseEvent) => void) | null;
  docResizeClickGuardHandler: ((e: MouseEvent) => void) | null;
}

export function getDocState(doc: Document): DocState {
  const key = `${config.addonRef}-hover-state`;
  let state = (doc as any)[key] as DocState | undefined;
  if (!state) {
    state = {
      hoverTimer: null,
      leaveTimer: null,
      edgeGraceTimer: null,
      expanded: false,
      contextMenuOpen: false,
      releaseContextMenuOnSidebarEnter: false,
      searchFocused: false,
      waitMouseMoveAfterInput: false,
      dialogOpen: false,
      inputPositionCleanup: null,
      widthObserverCleanup: null,
      searchDebounceTimer: null,
      menuToken: null,
      pinAnimRaf: null,
      wrapperAnimRaf: null,
      expandAnimationToken: null,
      resizing: false,
      suppressResizeClick: false,
      docSearchBlurHandler: null,
      docEdgeGraceMoveHandler: null,
      docResizeClickGuardHandler: null,
    };
    (doc as any)[key] = state;
  }
  return state;
}

export function setContextMenuOpen(doc: Document, open: boolean): void {
  const state = getDocState(doc);
  state.contextMenuOpen = open;
  if (!open) {
    state.menuToken = null;
    state.releaseContextMenuOnSidebarEnter = false;
  }
}

/**
 * Claim the menu-open collapse suppression with a fresh token; only a
 * release with the SAME token clears it. Without this, right-clicking a
 * second row while a menu is open let the FIRST menu's delayed close
 * callback clear the suppression the second menu had just armed — VT then
 * collapsed with a menu still open.
 */
export function claimContextMenuOpen(doc: Document): object {
  const state = getDocState(doc);
  clearLeaveTimer(doc);
  const token = {};
  state.contextMenuOpen = true;
  state.releaseContextMenuOnSidebarEnter = false;
  state.menuToken = token;
  return token;
}

export function deferContextMenuReleaseUntilSidebarEnter(
  doc: Document,
  token: object,
): void {
  const state = getDocState(doc);
  if (state.menuToken === token) {
    state.releaseContextMenuOnSidebarEnter = true;
  }
}

export function releaseDeferredContextMenuOnSidebarEnter(doc: Document): void {
  const state = getDocState(doc);
  if (state.contextMenuOpen && state.releaseContextMenuOnSidebarEnter) {
    setContextMenuOpen(doc, false);
  }
}

export function releaseContextMenuOpen(doc: Document, token: object): void {
  const state = getDocState(doc);
  if (state.menuToken === token) {
    state.contextMenuOpen = false;
    state.releaseContextMenuOnSidebarEnter = false;
    state.menuToken = null;
  }
}

export function isContextMenuOpen(doc: Document): boolean {
  return getDocState(doc).contextMenuOpen;
}

export function setDialogOpen(doc: Document, open: boolean): void {
  getDocState(doc).dialogOpen = open;
}

export function isDialogOpen(doc: Document): boolean {
  return getDocState(doc).dialogOpen;
}

export function setSearchFocused(doc: Document, focused: boolean): void {
  getDocState(doc).searchFocused = focused;
}

export function isSearchFocused(doc: Document): boolean {
  return getDocState(doc).searchFocused;
}

export function setWaitMouseMoveAfterInput(
  doc: Document,
  value: boolean,
): void {
  getDocState(doc).waitMouseMoveAfterInput = value;
}

export function isWaitingMouseMoveAfterInput(doc: Document): boolean {
  return getDocState(doc).waitMouseMoveAfterInput;
}

export function clearInputPositionListener(doc: Document): void {
  const state = getDocState(doc);
  if (state.inputPositionCleanup) {
    state.inputPositionCleanup();
    state.inputPositionCleanup = null;
  }
}

export function clearWidthObserver(doc: Document): void {
  const state = getDocState(doc);
  if (state.widthObserverCleanup) {
    state.widthObserverCleanup();
    state.widthObserverCleanup = null;
  }
}

export function getHoverTimer(doc: Document): TimerHandle | null {
  return getDocState(doc).hoverTimer;
}

export function setHoverTimer(doc: Document, timer: TimerHandle | null): void {
  getDocState(doc).hoverTimer = timer;
}

export function clearHoverTimer(doc: Document): void {
  const state = getDocState(doc);
  if (state.hoverTimer) {
    clearTimeout(state.hoverTimer);
    state.hoverTimer = null;
  }
}

/** Currently unused; kept as part of the state/timer helper set. */
function getLeaveTimer(doc: Document): TimerHandle | null {
  return getDocState(doc).leaveTimer;
}

export function setLeaveTimer(doc: Document, timer: TimerHandle | null): void {
  getDocState(doc).leaveTimer = timer;
}

export function clearLeaveTimer(doc: Document): void {
  const state = getDocState(doc);
  if (state.leaveTimer) {
    clearTimeout(state.leaveTimer);
    state.leaveTimer = null;
  }
}

export function clearEdgeGraceTimer(doc: Document): void {
  const state = getDocState(doc);
  if (state.edgeGraceTimer) {
    clearTimeout(state.edgeGraceTimer);
    state.edgeGraceTimer = null;
  }
}

export function cancelPendingCollapse(doc: Document): void {
  clearLeaveTimer(doc);
  clearEdgeGraceTimer(doc);
}

export function isFloatingExpanded(doc: Document): boolean {
  return getDocState(doc).expanded;
}

export function getFloatingExpanded(doc: Document): boolean {
  return isFloatingExpanded(doc);
}

/** True while the sidebar width resize handle is held down. */
export function isSidebarResizing(doc: Document): boolean {
  return getDocState(doc).resizing;
}

export function setFloatingExpanded(doc: Document, expanded: boolean): void {
  getDocState(doc).expanded = expanded;
}
