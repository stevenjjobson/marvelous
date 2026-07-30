import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '../stores/editorStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import type { CommitOutcome } from './types';

/** What happened to history on this save — only meaningful when the caller
 *  awaited the commit; the fire-and-forget path always reports 'pending'. */
export type SaveRecordOutcome =
  | CommitOutcome                        // committed | unchanged (+ short_hash)
  | { kind: 'skipped' }                  // commit: false (manual mode) or no repo
  | { kind: 'pending' }                  // fire-and-forget commit in flight
  | { kind: 'failed'; message: string }; // file saved; recording errored

export interface SaveResult {
  content: string;
  recorded: SaveRecordOutcome;
}

/** THE save implementation (useFileOperations delegates here). Writes to
 * disk, adopts the saved content as the tab baseline, then — when `commit`
 * (default true) — records a version via git_auto_commit (silent no-op
 * without a repo). `commit: false` is manual recording mode: plain write,
 * history stays the user's; git badges still refresh (repo dirt changed).
 *
 * The commit is fire-and-forget by default. Pass `awaitCommit` from flows
 * that end the process (close guard) or report the outcome (save panel) —
 * a commit still in flight dies with the process, and concurrent commits
 * race each other on HEAD. A save failure throws; a recording failure
 * never does (it lands in `recorded` as 'failed' — the file IS on disk).
 *
 * `note` is optional user-supplied text — it becomes this save's history
 * entry in place of the derived "Update <file>".
 */
export async function saveFile(
  path: string,
  content: string,
  opts?: { awaitCommit?: boolean; note?: string; commit?: boolean },
): Promise<SaveResult> {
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

  const refreshBadges = () => {
    const ws = useWorkspaceStore.getState();
    void ws.refreshGit();
    // Scoped: a save can only dirty the repos containing the file.
    void ws.refreshPinStatuses(path);
  };

  if (opts?.commit === false) {
    refreshBadges();
    return { content: updated, recorded: { kind: 'skipped' } };
  }

  const commit = invoke<CommitOutcome | null>('git_auto_commit', {
    path,
    action: 'update',
    note: opts?.note,
  });

  if (opts?.awaitCommit) {
    try {
      const outcome = await commit;
      refreshBadges();
      return { content: updated, recorded: outcome ?? { kind: 'skipped' } };
    } catch (err) {
      refreshBadges();
      return { content: updated, recorded: { kind: 'failed', message: String(err) } };
    }
  }

  void commit.then(refreshBadges).catch(() => {});
  return { content: updated, recorded: { kind: 'pending' } };
}
