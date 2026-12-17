// The viewer shows one document per window. Opening another replaces it,
// after offering to save the first if it has unsaved changes; closing the
// window offers the same. Wikilinks reach the markdown files beside the
// document, and every document opened joins the recent list under its own
// folder.

import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAppStore } from '../stores/appStore';
import { useDialogStore } from '../stores/dialogStore';
import { useEditorStore } from '../stores/editorStore';
import { useRecentStore } from '../stores/recentStore';
import { onDocumentOpened } from '../lib/document-events';
import { setLinkTargets } from '../lib/link-targets';
import { setOpenGuard } from '../lib/open-file';
import { basename, dirname } from '../lib/path';
import { writeFile } from '../lib/write-file';
import type { EditorTab, MarkdownFileEntry } from '../lib/types';

/** Offer to save a document with unsaved changes. Resolves 'go' once it is
 *  saved or the changes are let go, 'stay' when the question is put away. A
 *  failed save keeps the question open with the reason shown. */
export function askToSave(tab: EditorTab): Promise<'go' | 'stay'> {
  return new Promise((resolve) => {
    useDialogStore.getState().ask({
      kind: 'confirm',
      title: `Save changes to ${basename(tab.path)}?`,
      message: "If you don't save, your changes will be lost.",
      confirmLabel: 'Save',
      onConfirm: async () => {
        await writeFile(tab.path, tab.content);
        resolve('go');
      },
      alternative: { label: "Don't save", onChoose: () => resolve('go') },
      onCancel: () => resolve('stay'),
    });
  });
}

function activeTab(): EditorTab | undefined {
  const s = useEditorStore.getState();
  return s.tabs.find((t) => t.path === s.activeTabPath);
}

let linkTargets: MarkdownFileEntry[] = [];

export function registerViewer(): void {
  setOpenGuard(async (path) => {
    const current = activeTab();
    if (!current || current.path === path || !current.dirty) return true;
    return (await askToSave(current)) === 'go';
  });

  onDocumentOpened((path) => {
    const s = useEditorStore.getState();
    for (const t of s.tabs) if (t.path !== path) s.closeTab(t.path);
    const folder = dirname(path);
    useRecentStore.getState().opened(path, folder);
    void invoke<MarkdownFileEntry[]>('list_folder_markdown', { folder })
      .then((found) => { linkTargets = found; })
      .catch(() => { linkTargets = []; });
  });
  setLinkTargets(() => linkTargets);

  // Closing over unsaved changes: the shared close guard raises the flag and
  // keeps the window; this asks, then closes or stands down.
  useAppStore.subscribe((state, prev) => {
    if (!state.closeGuardOpen || prev.closeGuardOpen) return;
    const tab = activeTab();
    const close = () => void getCurrentWindow().destroy();
    if (!tab?.dirty) { close(); return; }
    void askToSave(tab).then((answer) => {
      if (answer === 'go') close();
      else useAppStore.getState().setCloseGuardOpen(false);
    });
  });
}
