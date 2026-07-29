// THE file-open path — single implementation shared by React callers
// (via useFileOperations' thin delegate), CodeMirror plugins (which can't
// use hooks), and the OS-association flow.

import { invoke } from '@tauri-apps/api/core';
import { useEditorStore, viewerKindForPath } from '../stores/editorStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { basename } from './path';

/** Open a file as the active editor tab. Viewer files (pdf/html) never
 *  touch read_file — PDFs aren't UTF-8; they render from disk via the
 *  asset protocol. DFD stripping happens in the store (openFile/reloadTab),
 *  not here. Silently no-ops on read failure (the file may have been
 *  deleted since the reference was made). */
export async function openFileByPath(
  path: string,
  opts?: { title?: string },
): Promise<void> {
  if (!path) return;
  const name = basename(path);
  // Tab title convention: markdown drops its extension (wikilink-style);
  // every other type keeps it visible.
  const title = opts?.title ?? name.replace(/\.md$/i, '');

  const viewerKind = viewerKindForPath(path);
  if (viewerKind) {
    useEditorStore.getState().openFile({
      path,
      title,
      content: '',
      dirty: false,
      viewerKind,
    });
    useWorkspaceStore.getState().setSelectedFile(path);
    return;
  }
  try {
    const content = await invoke<string>('read_file', { path });
    useEditorStore.getState().openFile({
      path,
      title,
      content,
      dirty: false,
      externallyModified: false,
    });
    useWorkspaceStore.getState().setSelectedFile(path);
  } catch (err) {
    console.error('Failed to open file:', path, err);
  }
}
