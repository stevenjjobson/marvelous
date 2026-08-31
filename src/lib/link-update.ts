// Rewriting the wikilinks a rename breaks.
//
// Scanned BEFORE the rename, applied AFTER it: the links still name the old
// stem while they are being found, and the new one does not exist yet.
//
// Two things this module exists to get right.
//
// RESOLUTION. The backend matches on normalized stem, which is a superset of
// what the app can actually resolve. Narrowing that down to refs which
// resolve to the file being renamed is what makes two folders each holding a
// `notes.md` safe: a `[[notes]]` that opens the OTHER one is dropped rather
// than rewritten to a name it never pointed at.
//
// OFFSET UNITS. Rust reports byte offsets; JS string indices are UTF-16 code
// units. They are never mixed — byte offsets are applied in Rust against a
// file, JS offsets in TS against an unsaved buffer.

import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '../stores/editorStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { shouldRecord } from './file-ops';
import { isInside, samePath } from './path';
import { resolveWikilink, scanWikilinks } from './wikilink';
import type {
  FileRewrite,
  MarkdownFileEntry,
  RewriteOutcome,
  WikiFileRefs,
  WikiRefSpan,
} from './types';

/** Whether a tab is open on a referencing file, and whether it has unsaved
 *  edits — which decides whether its links are fixed on disk or in the
 *  buffer. */
export type TabState = 'none' | 'clean' | 'dirty';

export interface LinkUpdateFile {
  path: string;
  title: string;
  byteLen: number;
  refs: WikiRefSpan[];
  tab: TabState;
}

export interface LinkUpdatePlan {
  /** The renamed file's path as it was BEFORE the rename. */
  oldPath: string;
  files: LinkUpdateFile[];
  totalRefs: number;
  /** The workspace file list as it looked at scan time. Held rather than
   *  re-fetched, because resolution has to be answered against the world the
   *  links were written in — after the rename the old stem is gone. */
  markdownFiles: MarkdownFileEntry[];
}

const EMPTY = (oldPath: string): LinkUpdatePlan => ({
  oldPath,
  files: [],
  totalRefs: 0,
  markdownFiles: [],
});

/**
 * What a rename of `oldPath` would break, per referencing file.
 *
 * Answers only inside the workspace: `get_wikilink_refs` resolves against the
 * open workspace root, so an Explorer file elsewhere has no answer to give.
 * Never throws — a failed scan degrades to "nothing to update", because the
 * rename itself is still valid and must not be blocked by it.
 */
export async function planLinkUpdate(oldPath: string): Promise<LinkUpdatePlan> {
  const root = useWorkspaceStore.getState().workspace?.path;
  if (!root || !isInside(oldPath, root)) return EMPTY(oldPath);

  let groups: WikiFileRefs[];
  let markdownFiles: MarkdownFileEntry[];
  try {
    [groups, markdownFiles] = await Promise.all([
      invoke<WikiFileRefs[]>('get_wikilink_refs', { path: oldPath }),
      invoke<MarkdownFileEntry[]>('list_markdown_files'),
    ]);
  } catch {
    return EMPTY(oldPath);
  }

  const tabs = useEditorStore.getState().tabs;
  const files: LinkUpdateFile[] = [];
  let totalRefs = 0;
  for (const g of groups) {
    const kept = g.refs.filter((r) =>
      samePath(resolveWikilink(r.stem, markdownFiles)?.path ?? '', oldPath),
    );
    if (kept.length === 0) continue;
    const tab = tabs.find((t) => samePath(t.path, g.path));
    files.push({
      path: g.path,
      title: g.title,
      byteLen: g.byteLen,
      refs: kept,
      tab: !tab ? 'none' : tab.dirty ? 'dirty' : 'clean',
    });
    totalRefs += kept.length;
  }
  return { oldPath, files, totalRefs, markdownFiles };
}

export interface LinkUpdateResult {
  /** Links actually rewritten. */
  updated: number;
  /** Files actually written or amended. */
  files: number;
  /** Files that were selected but left alone, with the reason to show. */
  skipped: { title: string; reason: string }[];
}

/**
 * Rewrite the selected files' links to `newStem`.
 *
 * Files with UNSAVED changes take a different path: the byte offsets came
 * from disk and do not describe the buffer, so their links are re-found in
 * the buffer itself and the tab is left dirty. Everything else is written on
 * disk, and a clean open tab then adopts the result — `reloadTab` makes disk
 * the new baseline, which is what stops the app's own write from arriving as
 * an external-change banner.
 */
export async function applyLinkUpdate(
  plan: LinkUpdatePlan,
  selected: LinkUpdateFile[],
  newStem: string,
): Promise<LinkUpdateResult> {
  const skipped: { title: string; reason: string }[] = [];
  let updated = 0;
  let touched = 0;

  const onDisk = selected.filter((f) => f.tab !== 'dirty');
  const inBuffer = selected.filter((f) => f.tab === 'dirty');
  const written: string[] = [];

  if (onDisk.length > 0) {
    const edits: FileRewrite[] = onDisk.map((f) => ({
      path: f.path,
      expectLen: f.byteLen,
      spans: f.refs.map((r) => ({
        offset: r.offset,
        len: r.len,
        expect: r.stem,
        replacement: newStem,
      })),
    }));
    const outcomes = await invoke<RewriteOutcome[]>('fs_rewrite_spans', { edits });
    for (const o of outcomes) {
      const f = onDisk.find((d) => samePath(d.path, o.path));
      if (!o.written) {
        skipped.push({
          title: f?.title ?? o.path,
          reason: o.reason ?? 'It could not be written.',
        });
        continue;
      }
      updated += f?.refs.length ?? 0;
      touched += 1;
      written.push(o.path);
      if (f?.tab === 'clean') {
        try {
          const text = await invoke<string>('read_file', { path: o.path });
          useEditorStore.getState().reloadTab(o.path, text);
        } catch {
          // The disk write succeeded, which is the part that mattered. A tab
          // that failed to re-read just shows the watcher's banner instead.
        }
      }
    }
  }

  for (const f of inBuffer) {
    const tab = useEditorStore.getState().tabs.find((t) => samePath(t.path, f.path));
    if (!tab) {
      skipped.push({ title: f.title, reason: 'Its tab closed before this ran.' });
      continue;
    }
    const before = tab.content;
    const matches = scanWikilinks(before).filter((m) =>
      samePath(resolveWikilink(m.stem, plan.markdownFiles)?.path ?? '', plan.oldPath),
    );
    if (matches.length === 0) {
      skipped.push({ title: f.title, reason: 'Its unsaved copy no longer has those links.' });
      continue;
    }
    // Descending, so replacing one span cannot move the next one.
    let text = before;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const m = matches[i];
      text = text.slice(0, m.stemFrom) + newStem + text.slice(m.stemTo);
    }
    useEditorStore.getState().updateTabContent(f.path, text);
    updated += matches.length;
    touched += 1;
  }

  // History, only where the repo is recording — same rule a save follows, so
  // a link update records exactly when a save of the same file would have.
  for (const path of written) {
    if (!shouldRecord(path)) continue;
    try {
      await invoke('git_auto_commit', { path, action: 'update' });
    } catch (err) {
      // The files are already correct on disk; history is never allowed to
      // turn that into a failure.
      console.error('Recording the link update in history failed:', err);
    }
  }
  if (written.length > 0) void useWorkspaceStore.getState().refreshGit();
  // The rename bumped this once already, but that was BEFORE these links were
  // rewritten — anything that rescanned then cached the answer from the gap.
  if (touched > 0) useWorkspaceStore.getState().bumpLinkGraph();

  return { updated, files: touched, skipped };
}
