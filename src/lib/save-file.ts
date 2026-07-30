import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '../stores/editorStore';
import { useWorkspaceStore } from '../stores/workspaceStore';

/** THE save implementation (useFileOperations delegates here). Writes to
 * disk, adopts the saved content as the tab baseline, then auto-commits
 * when the workspace is a git repo (the command silently no-ops otherwise).
 *
 * The commit is fire-and-forget by default (keyboard/toolbar saves). Pass
 * `awaitCommit` from flows that end the process — the close guard destroys
 * the window after saving, and a commit still in flight would die with it
 * (and concurrent commits race each other on HEAD). Commit errors are
 * non-fatal either way: a file outside the workspace repo saves fine.
 *
 * `note` is the optional user-supplied "save with note" text — it becomes
 * this save's history entry in place of the derived "Update <file>".
 */
export async function saveFile(
  path: string,
  content: string,
  opts?: { awaitCommit?: boolean; note?: string },
): Promise<string> {
  let updated: string;
  try {
    updated = await invoke<string>('save_file', { path, content });
  } catch (err) {
    console.error('Failed to save file:', err);
    throw err;
  }
  // One render: adopt saved content as the new baseline AND clear
  // dirty + externallyModified together.
  useEditorStore.getState().reloadTab(path, updated);

  const commit = invoke('git_auto_commit', { path, action: 'update', note: opts?.note })
    .then(() => {
      const ws = useWorkspaceStore.getState();
      void ws.refreshGit();
      // Scoped: a save can only dirty the repos containing the file.
      void ws.refreshPinStatuses(path);
    })
    .catch(() => {});

  if (opts?.awaitCommit) await commit;
  return updated;
}
