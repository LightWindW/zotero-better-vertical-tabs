/**
 * Doc-scoped one-shot mark.
 *
 * Several animation flows mark a value on the document right before a re-render
 * and let the render post-processing consume it once to replay an animation on
 * the fresh DOM (quick-create category entrance, category color cross-fade,
 * multi-tab cascade release, drop-outline fade, category reorder release).
 * Each of them needs the same three pieces:
 *
 * - a document expando holding the value,
 * - a stale timer (2s in practice): a mark whose render never came must expire,
 *   otherwise a later unrelated render would replay it on the wrong element,
 * - a consume that clears the value and the timer.
 *
 * This module owns that machinery; callers keep their own value type and key.
 */

export interface DocMark<T> {
  /** Store the value and (re)arm the stale timer. */
  mark(doc: Document, value: T): void;
  /** Take the pending value (once) and clear the stale timer. */
  consume(doc: Document): T | null;
  /** Drop the pending value without consuming it. */
  clear(doc: Document): void;
}

export function createDocMark<T>(options: {
  key: string;
  staleMs: number;
}): DocMark<T> {
  const { key, staleMs } = options;
  const timeoutKey = `${key}StaleTimeout`;

  const clearStaleTimer = (doc: Document): void => {
    const win = doc.defaultView;
    const existing = (doc as any)[timeoutKey] as number | undefined;
    if (existing !== undefined && win) {
      win.clearTimeout(existing);
    }
    delete (doc as any)[timeoutKey];
  };

  const mark = (doc: Document, value: T): void => {
    clearStaleTimer(doc);
    (doc as any)[key] = value;
    const win = doc.defaultView;
    if (win) {
      (doc as any)[timeoutKey] = win.setTimeout(() => {
        delete (doc as any)[key];
        delete (doc as any)[timeoutKey];
      }, staleMs);
    }
  };

  const consume = (doc: Document): T | null => {
    const value = (doc as any)[key] as T | undefined;
    delete (doc as any)[key];
    clearStaleTimer(doc);
    return value ?? null;
  };

  const clear = (doc: Document): void => {
    delete (doc as any)[key];
    clearStaleTimer(doc);
  };

  return { mark, consume, clear };
}
