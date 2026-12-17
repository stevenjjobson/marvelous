// Shared handle to the live CodeMirror EditorView for the active markdown tab.
//
// The OutlineBar is a sibling of the editor (not a CM extension), so it can't
// reach the view through the React tree. This module-level handle lets it
// command scrolls without prop-drilling through ResizablePanels → panels.map →
// MarkdownEditor. Set by MarkdownEditor via CodeMirror's `onCreateEditor`.
//
// Cleared with an IDENTITY CHECK: ResizablePanels remounts MarkdownEditor on
// every editor-mode switch (key={panelKey}), so a blind clear on unmount could
// null a freshly-mounted view during the mount/unmount overlap. `clear` only
// nulls the ref when the departing view is still the active one.
//
// Phase 14.3 Track 5b.
import type { EditorView } from '@codemirror/view';

let activeView: EditorView | null = null;
let activePath: string | null = null;

export function setActiveEditorView(view: EditorView, path: string): void {
  activeView = view;
  activePath = path;
}

/** Null between one editor and the next, too: each tab has its own, and the
 *  one just left is off the page before the new one is on it. */
export function getActiveEditorView(): EditorView | null {
  return activeView?.dom.isConnected ? activeView : null;
}

/** The editor showing this document, waited for while it is on its way. Null
 *  when none comes, as while the document is being compared. */
export async function editorShowing(path: string): Promise<EditorView | null> {
  for (let tries = 0; tries < 100; tries++) {
    const view = getActiveEditorView();
    if (view && activePath === path) return view;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

export function clearActiveEditorView(view: EditorView): void {
  if (activeView === view) activeView = null;
}
