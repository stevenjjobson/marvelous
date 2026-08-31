// Rewriting the wikilinks a rename breaks.
//
// Scanned BEFORE the rename, applied AFTER it: the links still name the old
// stem while they are being found, and the new one does not exist yet.
//
// Three things this module exists to get right.
//
// RESOLUTION. The backend matches on normalized stem, which is a superset of
// what the app can actually resolve. Narrowing that down to refs which
// resolve to the file being renamed is what makes two folders each holding a
// `notes.md` safe: a `[[notes]]` that opens the OTHER one is dropped rather
// than rewritten to a name it never pointed at.
//
// QUOTED LINKS. A link inside a code fence is separated out, never dropped.
// Silently declining to update something is the same failure as silently
// updating it — the app decided alone and did not say so. They are offered
// unticked instead.
//
// UNSAVED BUFFERS. Their rewrite runs through the backend on the buffer TEXT
// rather than in TS, so a buffer and a file cannot disagree about what counts
// as a link or about what sits in a fence. The disk path's byte offsets do
// not describe a buffer, and a second fence implementation in TS would be
// exactly the drift this arc removed.

import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '../stores/editorStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { shouldRecord } from './file-ops';
import { basename, isInside, samePath } from './path';
import { resolveWikilink } from './wikilink';
import type {
  FileRewrite,
  MarkdownFileEntry,
  RewriteOutcome,
  TextRewrite,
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
  /** Ordinary prose links. Pre-selected. */
  refs: WikiRefSpan[];
  /** Links inside a fence or inline code. Offered, never pre-selected. */
  codeRefs: WikiRefSpan[];
  tab: TabState;
}

/** One file's answer: which of its two groups to rewrite. */
export interface LinkUpdateChoice {
  file: LinkUpdateFile;
  links: boolean;
  codeLinks: boolean;
}

export interface LinkUpdatePlan {
  /** The renamed file's path as it was BEFORE the rename. */
  oldPath: string;
  files: LinkUpdateFile[];
  totalRefs: number;
  totalCodeRefs: number;
  /** The workspace file list as it looked at scan time. Held rather than
   *  re-fetched, because resolution has to be answered against the world the
   *  links were written in — after the rename the old stem is gone. */
  markdownFiles: MarkdownFileEntry[];
}

const EMPTY = (oldPath: string): LinkUpdatePlan => ({
  oldPath,
  files: [],
  totalRefs: 0,
  totalCodeRefs: 0,
  markdownFiles: [],
});

/** A path's wikilink target form — the filename without its extension. */
export function stemOf(path: string): string {
  return basename(path).replace(/\.md$/i, '');
}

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
  let totalCodeRefs = 0;
  for (const g of groups) {
    const kept = g.refs.filter((r) =>
      samePath(resolveWikilink(r.stem, markdownFiles)?.path ?? '', oldPath),
    );
    if (kept.length === 0) continue;
    const refs = kept.filter((r) => !r.inCode);
    const codeRefs = kept.filter((r) => r.inCode);
    const tab = tabs.find((t) => samePath(t.path, g.path));
    files.push({
      path: g.path,
      title: g.title,
      byteLen: g.byteLen,
      refs,
      codeRefs,
      tab: !tab ? 'none' : tab.dirty ? 'dirty' : 'clean',
    });
    totalRefs += refs.length;
    totalCodeRefs += codeRefs.length;
  }
  return { oldPath, files, totalRefs, totalCodeRefs, markdownFiles };
}

export interface LinkUpdateResult {
  /** Links actually rewritten. */
  updated: number;
  /** Files actually written or amended. */
  files: number;
  /** Files that were selected but left alone, with the reason to show. */
  skipped: { title: string; reason: string }[];
}

/** The spans this choice actually asks for. */
function chosenSpans(choice: LinkUpdateChoice): WikiRefSpan[] {
  return [
    ...(choice.links ? choice.file.refs : []),
    ...(choice.codeLinks ? choice.file.codeRefs : []),
  ];
}

/**
 * Rewrite the chosen links to `newStem`.
 *
 * Files with UNSAVED changes go through the backend's text rewrite on their
 * buffer; everything else is written on disk, and a clean open tab then adopts
 * the result — `reloadTab` makes disk the new baseline, which is what stops the
 * app's own write from arriving as an external-change banner.
 */
export async function applyLinkUpdate(
  plan: LinkUpdatePlan,
  choices: LinkUpdateChoice[],
  newStem: string,
): Promise<LinkUpdateResult> {
  const skipped: { title: string; reason: string }[] = [];
  let updated = 0;
  let touched = 0;

  const wanted = choices.filter((c) => chosenSpans(c).length > 0);
  const onDisk = wanted.filter((c) => c.file.tab !== 'dirty');
  const inBuffer = wanted.filter((c) => c.file.tab === 'dirty');
  const written: string[] = [];

  if (onDisk.length > 0) {
    const edits: FileRewrite[] = onDisk.map((c) => ({
      path: c.file.path,
      expectLen: c.file.byteLen,
      spans: chosenSpans(c).map((r) => ({
        offset: r.offset,
        len: r.len,
        expect: r.stem,
        replacement: newStem,
      })),
    }));
    const outcomes = await invoke<RewriteOutcome[]>('fs_rewrite_spans', { edits });
    for (const o of outcomes) {
      const c = onDisk.find((d) => samePath(d.file.path, o.path));
      if (!o.written) {
        skipped.push({
          title: c?.file.title ?? o.path,
          reason: o.reason ?? 'It could not be written.',
        });
        continue;
      }
      updated += c ? chosenSpans(c).length : 0;
      touched += 1;
      written.push(o.path);
      if (c?.file.tab === 'clean') {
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

  const oldStem = stemOf(plan.oldPath);
  for (const c of inBuffer) {
    const tab = useEditorStore.getState().tabs.find((t) => samePath(t.path, c.file.path));
    if (!tab) {
      skipped.push({ title: c.file.title, reason: 'Its tab closed before this ran.' });
      continue;
    }
    // Exact spellings, not the normalized form: `[[notes]]` and `[[Notes]]`
    // normalize alike but can resolve to different files.
    const stems = [...new Set(chosenSpans(c).map((r) => r.stem))];
    let out: TextRewrite;
    try {
      out = await invoke<TextRewrite>('rewrite_text_links', {
        content: tab.content,
        oldStem,
        stems,
        newStem,
        includeBody: c.links,
        includeCode: c.codeLinks,
      });
    } catch {
      skipped.push({ title: c.file.title, reason: 'Its unsaved copy could not be rewritten.' });
      continue;
    }
    if (out.replaced === 0) {
      skipped.push({ title: c.file.title, reason: 'Its unsaved copy no longer has those links.' });
      continue;
    }
    useEditorStore.getState().updateTabContent(c.file.path, out.text);
    updated += out.replaced;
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
