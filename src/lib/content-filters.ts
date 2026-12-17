// How text is cleaned on its way into the editor.
//
// Two moments: a file's content when it is opened, reloaded or re-read by
// the watcher (`load`), and text pasted into a markdown document (`paste`).
// Out of the box both leave the text exactly as it is. An app that knows a
// file format with machine-written layers registers filters that remove them
// (the full app registers its own this way), once at startup and
// before any file opens.
//
// Every comparison against the disk runs through the same load filter
// (cleanForDiff in diff.ts, the file watcher's baseline), so "unchanged" means
// the same thing everywhere.

type Filter = (text: string) => string;

const same: Filter = (text) => text;
let load: Filter = same;
let paste: Filter = same;

export function setContentFilters(filters: { load?: Filter; paste?: Filter }): void {
  if (filters.load) load = filters.load;
  if (filters.paste) paste = filters.paste;
}

/** A file's content as the editor should hold it. */
export function cleanOnLoad(text: string): string {
  return load(text);
}

/** Text pasted into a markdown document, as it should land. */
export function cleanOnPaste(text: string): string {
  return paste(text);
}

/** Normalize line endings to LF. Deliberately not part of the load filter
 *  (whose output Save As writes to disk) and not applied when a tab opens
 *  (that would change the bytes of an untouched CRLF file on save). Compose
 *  it explicitly where comparison needs it (cleanForDiff). */
export function normalizeEol(s: string): string {
  return s.replace(/\r\n?/g, '\n');
}
