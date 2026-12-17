// Pieces of the editor window that only some apps have.
//
// The editor, its toolbar and its context menu are shared. A few things that
// sit inside them belong to the full app alone: the save panel that shows
// what a save will change and records a version, the side panel with links
// and file history, extra context-menu items and the Ctrl+K palette. Shared code shows each piece when the app
// has registered it and leaves its place empty when it hasn't. The viewer
// registers none, and Save simply writes the file.
//
// Registered once at startup, before the first render: the hooks below are
// called during render, so swapping them later would break React's rule that
// a component calls the same hooks every time.

import type { ComponentType } from 'react';
import type { ContextMenuItem } from '../components/shared/UniversalContextMenu';
import type { EditorTab } from './types';
import { useEditorStore } from '../stores/editorStore';
import { useDialogStore } from '../stores/dialogStore';
import { writeFile } from './write-file';

export interface AppParts {
  /** Shown over the editor while `savePanelOpen` is set. Registering it
   *  makes Save open the panel instead of writing straight away. */
  SavePanel?: ComponentType<{ tab: EditorTab }>;
  /** Shown beside the editor while the links or history toggle is on.
   *  Without it, the toolbar offers neither toggle. */
  SidePanel?: ComponentType<{ filePath: string }>;
  /** Whether the open document has a file history to show. */
  useHistoryAvailable?: () => boolean;
  /** Extra context-menu items for a selection in the editor, placed after
   *  the clipboard items. */
  editorMenuItems?: (path: string | null) => ContextMenuItem[];
  /** What Ctrl+K does inside the editor. */
  togglePalette?: () => void;
}

let parts: AppParts = {};

export function registerAppParts(p: AppParts): void {
  parts = p;
}

export function appParts(): Readonly<AppParts> {
  return parts;
}

const noHistory = () => false;

/** Hook form of `useHistoryAvailable`, false when the app has no history. */
export function useHistoryAvailable(): boolean {
  return (parts.useHistoryAvailable ?? noHistory)();
}

/** Save, as the toolbar button, the context menu and Ctrl+S mean it. With a
 *  save panel registered this opens it; otherwise the active document is
 *  written to disk, and a failure is reported in a dialog. */
export function saveActiveDocument(): void {
  const s = useEditorStore.getState();
  const tab = s.tabs.find((t) => t.path === s.activeTabPath);
  if (!tab || !tab.dirty || tab.viewerKind) return;
  if (parts.SavePanel) {
    s.setSavePanelOpen(true);
    return;
  }
  writeFile(tab.path, tab.content).catch((err) => {
    useDialogStore.getState().ask({
      kind: 'confirm',
      title: 'The document could not be saved',
      message: `${String(err)} Your changes are still here; try Save As to write them somewhere else.`,
      confirmLabel: 'OK',
      onConfirm: () => {},
    });
  });
}
