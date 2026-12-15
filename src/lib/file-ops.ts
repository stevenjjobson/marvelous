// Frontend half of the file operations: invoke the command, then bring the
// app's own state back in line with what just happened on disk.
//
// The git badge and the pin monitors have to be told. The trees would catch up
// on their own (lib/tree-watcher), but not before the next line runs, and a
// folder outside the workspace not until focus. The tab holding a renamed file
// has to be re-keyed or it keeps pointing at a path that no longer exists,
// where save_file now fails rather than recreating the folder underneath it.
//
// Every path change reaching this module is a SINGLE path. Folders cannot be
// moved or deleted, and can only be renamed while empty, so no operation ever
// shifts the path of a file that already exists inside a folder. That is what
// keeps this file free of prefix matching.

import { invoke } from '@tauri-apps/api/core';
import { useEditorStore, viewerKindForPath } from '../stores/editorStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { openFileByPath } from './open-file';
import { isInside } from './path';
import { resolveRecordingMode } from './recording';

/** Bring the trees and the git surfaces back in line. Called after every
 *  operation, so callers can rely on the workspace tree being current when it
 *  returns. The Explorer follows without being waited for. */
async function refreshAfter(path: string): Promise<void> {
  const ws = useWorkspaceStore.getState();
  ws.refreshExplorer();
  await ws.refreshTree();
  void ws.refreshGit();
  void ws.refreshPinStatuses(path);
}

/** Whether this path's repository is in version-recording mode. Same
 *  resolution the save panel uses, so a delete records exactly when a save of
 *  the same file would have. */
export function shouldRecord(path: string): boolean {
  const ws = useWorkspaceStore.getState();
  const git = ws.workspace?.git;
  if (!git || !isInside(path, git.repo_root)) return false;
  return resolveRecordingMode(git.repo_root, ws.recordingModes, ws.lastRecordingMode) === 'record';
}

/** Record a path change in history, when the repo is recording.
 *
 *  Two commits, not one: auto_commit takes a single path and a single action,
 *  so a rename lands as the old path removed and the new one added. Git's
 *  rename detection works within one diff and cannot pair them across two
 *  commits, so `log --follow` will not trace through this. A single-commit
 *  rename needs auto_commit's careful shared-index handling generalised over
 *  a set of paths — worth doing, not worth blocking this on.
 *
 *  What it does fix is the phantom: without recording the delete, the removed
 *  path counts as an uncommitted change forever, and the repo badge and every
 *  pin monitor stay dirty with no later save able to clear them. */
async function recordPathChange(from: string | null, to: string | null): Promise<void> {
  try {
    if (from && shouldRecord(from)) {
      await invoke('git_auto_commit', { path: from, action: 'delete' });
    }
    if (to && shouldRecord(to)) {
      await invoke('git_auto_commit', { path: to, action: 'update' });
    }
  } catch (err) {
    // History is never allowed to fail the operation — the disk change has
    // already happened and is the thing that mattered.
    console.error('Recording the change in history failed:', err);
  }
}

/** Make a just-created path visible. Creating something inside a collapsed
 *  folder otherwise looks like nothing happened — the row exists, three levels
 *  down, behind a chevron nobody opened. */
async function revealInTrees(dirPath: string): Promise<void> {
  const ws = useWorkspaceStore.getState();
  ws.expandWorkspaceTo(dirPath);
  // The Explorer's expansion loads each level from disk, so only pay for it
  // when the Explorer is the tree actually on screen.
  if (ws.sidebarMode === 'explorer') await ws.expandExplorerTo(dirPath);
}

export async function createNote(dir: string, name: string): Promise<string> {
  const path = await invoke<string>('fs_create_file', { dir, name, content: '' });
  await refreshAfter(path);
  await revealInTrees(dir);
  // Opening it selects the row and puts the caret in the editor, so the note
  // is ready to type into rather than merely existing.
  await openFileByPath(path);
  return path;
}

export async function createFolder(dir: string, name: string): Promise<string> {
  const path = await invoke<string>('fs_create_dir', { dir, name });
  await refreshAfter(path);
  // Expand the new folder itself, not just its parent — an empty folder that
  // arrives collapsed gives no sign it was created.
  await revealInTrees(path);
  return path;
}

/**
 * Rename a file, or an empty folder. The backend enforces emptiness; this
 * side only has to deal with a tab that was open on the file.
 */
export async function renameEntry(path: string, name: string): Promise<string> {
  const newPath = await invoke<string>('fs_rename', { path, name });
  const ed = useEditorStore.getState();
  if (ed.tabs.some((t) => t.path === path)) {
    if (viewerKindForPath(path) !== viewerKindForPath(newPath)) {
      // The rename crossed the text/viewer boundary. Re-keying would leave a
      // text buffer aimed at a PDF — which the next save would write over it
      // — or a viewer tab with nothing to load. Replace the tab instead.
      ed.closeTab(path);
      await openFileByPath(newPath);
    } else {
      ed.rekeyTab(path, newPath);
    }
  }
  await recordPathChange(path, newPath);
  await refreshAfter(newPath);
  return newPath;
}

export async function duplicateFile(path: string): Promise<string> {
  const copy = await invoke<string>('fs_duplicate', { path });
  await recordPathChange(null, copy);
  await refreshAfter(copy);
  return copy;
}

export async function moveFile(path: string, toDir: string): Promise<string> {
  const newPath = await invoke<string>('fs_move', { path, toDir });
  // A move keeps the filename, so the tab's kind cannot change — a plain
  // re-key is always right here.
  useEditorStore.getState().rekeyTab(path, newPath);
  await recordPathChange(path, newPath);
  await refreshAfter(newPath);
  return newPath;
}

/**
 * Move a file to the OS recycle bin.
 *
 * CLOSES THE TAB, discarding unsaved edits — callers must confirm first when
 * the tab is dirty. That closure is not tidiness: the close-guard's exit save
 * loop writes every dirty tab on the way out, so a dirty tab left open on a
 * trashed file would silently write it back and undo the delete.
 */
export async function trashFile(path: string): Promise<void> {
  await invoke('fs_trash', { path });
  useEditorStore.getState().closeTab(path);
  await recordPathChange(path, null);
  await refreshAfter(path);
}

/** Repository root containing this path, or null when it is not in one.
 *  Cheap enough to call per right-click; deliberately not cached, because
 *  repositories are created and moved outside the app. */
export function discoverRepoRoot(path: string): Promise<string | null> {
  return invoke<string | null>('git_discover_root', { path });
}
