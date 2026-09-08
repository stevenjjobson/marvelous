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

/**
 * Open `path`, and optionally land on a line and light up a term.
 *
 * `line` is 0-based and may be null: null means "no particular line, just show
 * me the term", which is what opening a file by NAME wants. `query`, when
 * given, becomes the editor's search query — lighting every match in the file
 * and ticking them down the minimap — but only if the term is actually in the
 * document. The editor decides that, because it is the only party holding the
 * buffer.
 */
export async function openFileAtLine(
  path: string,
  line: number | null,
  query?: string,
): Promise<void> {
  const store = useEditorStore.getState();

  // Viewer tabs (pdf/html) render in an iframe with no editor and no lines,
  // so the file opens and the rest is dropped rather than left pending.
  if (viewerKindForPath(path)) {
    await openFileByPath(path);
    return;
  }

  // Preview mounts no editor, so there is nothing to scroll — steer to live,
  // the same call Ctrl+F already makes. Only when a LINE was asked for: being
  // sent to a line needs an editor, whereas opening a file by name does not,
  // and changing someone's view mode is not a side effect to hand out for
  // free.
  if (line !== null && store.editorMode === 'preview') store.setEditorMode('live');

  store.requestReveal(path, line, query);
  await openFileByPath(path);

  // openFileByPath no-ops silently when the file cannot be read (it may have
  // been deleted since the scan saw it). Without this the reveal would sit in
  // the store and fire on whenever that path was opened next.
  if (!useEditorStore.getState().tabs.some((t) => t.path === path)) {
    useEditorStore.getState().clearReveal();
  }
}
