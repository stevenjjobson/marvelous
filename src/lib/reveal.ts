// Open a file AND land on one of its lines — the action behind a content
// search hit, where the file alone is not the answer.
//
// The scroll is not issued here. It is parked in the editor store and consumed
// by MarkdownEditor once that file's content has actually rendered, because
// the editor is NOT remounted on a tab switch (EditorPane's panelKey carries
// panel ids, not the path). The live EditorView therefore still holds the
// PREVIOUS document for a beat after the tab changes, and scrolling it then
// lands on the wrong line of the wrong file — or throws past the end of a
// shorter one. Waiting on frames would only make that race likely to be won.

import { useEditorStore, viewerKindForPath } from '../stores/editorStore';
import { openFileByPath } from './open-file';

/** Open `path` and reveal its 0-based `line`. `query`, when given, is the term
 *  that found the line: it becomes the editor's search query, which lights
 *  every match in the file and ticks them down the minimap. */
export async function openFileAtLine(path: string, line: number, query?: string): Promise<void> {
  const store = useEditorStore.getState();

  // Viewer tabs (pdf/html) render in an iframe with no editor and no lines,
  // so the file opens and the line is dropped rather than left pending.
  if (viewerKindForPath(path)) {
    await openFileByPath(path);
    return;
  }

  // Preview mounts no editor, so there is nothing to scroll. Steer to live —
  // the same call Ctrl+F already makes, for the same reason.
  if (store.editorMode === 'preview') store.setEditorMode('live');

  store.requestReveal(path, line, query);
  await openFileByPath(path);

  // openFileByPath no-ops silently when the file cannot be read (it may have
  // been deleted since the scan saw it). Without this the reveal would sit in
  // the store and fire on whenever that path was opened next.
  if (!useEditorStore.getState().tabs.some((t) => t.path === path)) {
    useEditorStore.getState().clearReveal();
  }
}
