// Each open document's editor state: its undo history and its selection.
//
// One editor shows one tab at a time, and it is replaced on every change of tab
// or view. Its undo history used to be shared instead, with a change of tab
// entering it as an edit, so Ctrl+Z could put one document's text into another.

import { historyField } from '@codemirror/commands';
import type { EditorState } from '@codemirror/state';

const kept = new Map<string, EditorState>();
const fields = { history: historyField };

export const keepState = (path: string, state: EditorState): void => { kept.set(path, state); };
export const dropState = (path: string): void => { kept.delete(path); };

export function moveState(from: string, to: string): void {
  const state = kept.get(from);
  kept.delete(from);
  if (state) kept.set(to, state);
}

/** What a new editor for this document resumes from. Nothing when the text has
 *  changed without an editor (a reload, a compare): undoing from there would
 *  work on a document that no longer exists. */
export function resumeState(path: string, content: string) {
  const state = kept.get(path);
  if (!state || state.doc.toString() !== content) return undefined;
  return { json: state.toJSON(fields), fields };
}
