import { dropState, moveState } from '../lib/editor-states';
import { create } from 'zustand';
import { sameFind, type LiveFind } from '../lib/rendered-find';
import { cleanOnLoad } from '../lib/content-filters';
import { objectTypeFor } from '../lib/object-types';
import { basename } from '../lib/path';
import type { EditorMode, EditorTab } from '../lib/types';

/** Editor language for a file path — the axis `buildMarkdownExtensions`
 *  keys on. YAML gets a first-class yaml parse (Live/Edit render it
 *  correctly); 'code' covers the curated programming-language set (parser
 *  lazy-loaded from @codemirror/language-data, edit mode only); everything
 *  else rides the markdown pipeline. Keep CODE_EXTS in sync with FILE_EXTS
 *  in src-tauri/src/commands/workspace_commands.rs — Rust gates what the
 *  trees show, this gates how it parses. */
export type EditorLanguage = 'markdown' | 'yaml' | 'code';
const CODE_EXTS = new Set([
  'json', 'toml', 'js', 'jsx', 'ts', 'tsx', 'py', 'rs', 'go', 'java',
  'c', 'cpp', 'h', 'cs', 'sh', 'ps1', 'css', 'sql', 'xml',
]);
export function editorLanguageForPath(path: string): EditorLanguage {
  if (/\.ya?ml$/i.test(path)) return 'yaml';
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return CODE_EXTS.has(ext) ? 'code' : 'markdown';
}

/** Viewer routing for a file path — non-null means the file opens as a
 *  read-only viewer tab and must NEVER go through read_file (they are not
 *  UTF-8). PDF and HTML have a page of their own; anything else is shown by its
 *  object type, whose id this then is. */
export function viewerKindForPath(path: string): string | null {
  if (/\.pdf$/i.test(path)) return 'pdf';
  if (/\.html?$/i.test(path)) return 'html';
  return objectTypeFor(path)?.id ?? null;
}

/** Tab title convention: markdown drops its extension (wikilink-style),
 *  every other type keeps it visible. Beside viewerKindForPath because a
 *  rename has to re-derive it, and the rule previously lived only in
 *  open-file.ts where a re-key could not reach it. */
export function tabTitleForPath(path: string): string {
  return basename(path).replace(/.md$/i, '');
}

/** Single source of truth for mode availability per language — consumed by
 *  modeOverrideFor (store steering) AND EditorToolbar (button disabling) so
 *  the two can't drift. */
export function modeDisabledFor(language: EditorLanguage, mode: EditorMode): boolean {
  if (language === 'code') return mode !== 'edit';
  if (language === 'yaml') return mode === 'preview' || mode === 'split';
  return false;
}

/** Mode steering when a tab becomes active, keyed by file type. The
 *  editorMode is global/sticky across tabs, so activating a structured
 *  non-markdown file must step it OUT of modes that would mis-render it:
 *  code files (incl. json/toml) get a real language parse but no markdown
 *  render semantics → force plain source 'edit'; yaml parses natively so
 *  Live/Edit are fine and only the markdown-renderer modes step over to
 *  'live' (preview and split reflow YAML as paragraphs). Viewer tabs
 *  (pdf/html) don't use the editor at all — leave the mode untouched.
 *  Markdown tabs never steer. Applied on every activation path (openFile
 *  new + existing tab, setActiveTab, closeTab's neighbor pick);
 *  EditorToolbar disables the unavailable modes so the picker can't
 *  re-break the steered state. */
function modeOverrideFor(
  path: string | null,
  mode: EditorMode,
): { editorMode: EditorMode } | Record<string, never> {
  if (!path) return {};
  if (viewerKindForPath(path)) return {};
  const language = editorLanguageForPath(path);
  if (!modeDisabledFor(language, mode)) return {};
  return { editorMode: language === 'code' ? 'edit' : 'live' };
}

export interface CompareState {
  path: string;
  fromHash: string;
  toHash: string;
  fromLabel: string;
  toLabel: string;
  fromContent: string;
  toContent: string;
}

interface EditorState {
  tabs: EditorTab[];
  activeTabPath: string | null;
  editorMode: EditorMode;
  chatPanelOpen: boolean;
  wikilinksOpen: boolean;
  historyOpen: boolean;
  outlineOpen: boolean;
  // Topmost visible doc line (0-based) in the active editor, written by the
  // MarkdownEditor scroll tracker. ONLY OutlineBar should select this — it
  // derives the active-section highlight from it. Phase 14.3 Track 5b.
  editorTopLine: number;
  /** Caret position in the active editor, 1-based, plus how much is selected.
   *  Only meaningful while an editor is mounted — the status bar gates on that
   *  rather than the store clearing it, so a preview-mode tab never shows a
   *  caret that belongs to something else. */
  cursor: { line: number; col: number; selected: number } | null;
  /** Matches for the live in-document search, or null when no search is
   *  running. Written by MarkdownEditor's tracker from CodeMirror's OWN search
   *  state — the same source as the minimap ticks and the in-document
   *  highlights, so a reader cannot be shown a count that disagrees with the
   *  marks it is counting. In Preview, which mounts no editor, usePreviewFind
   *  writes the page's own count. `capped` means the walk stopped early. */
  searchMatches: { count: number; capped: boolean } | null;
  /** The search now in force, or null. Published by the editor while its panel
   *  is open and kept when the editor unmounts, so a change of view carries it:
   *  Preview and Split highlight it in the page, and the next editor opens its
   *  panel on it. One for the app, not one per tab: the search stays in force as
   *  you go from one tab to the next. */
  liveFind: LiveFind | null;
  compareState: CompareState | null;
  /** Pre-transfer snapshots, keyed by tab path. Written on the FIRST
   *  hunk-apply of a compare session (slot existence IS the first-apply
   *  guard) so "Restore pre-transfer content" can undo the whole batch —
   *  the diff view unmounts the editor, so CM history can't carry this.
   *  Cleared on restore, compare close, tab close, and disk reload (a
   *  reload invalidates the pre-transfer baseline). */
  preTransferSnapshots: Record<string, { content: string; wasDirty: boolean }>;
  /** Save panel (Ctrl+S / toolbar Save): visible-impact save flow. Global
   *  so the App-level keyboard handler can open/confirm it. */
  savePanelOpen: boolean;
  /** A line some other surface has asked to be revealed in a file (0-based).
   *  Consumed by MarkdownEditor once THAT file's content has rendered, which
   *  is why this is a store field and not a scroll issued at the call site:
   *  each tab has its own editor, which does not exist yet for a beat after
   *  the tab changes.
   *
   *  `query`, when present, is the term that found this line — handed to
   *  CodeMirror's own search so every other match in the file lights up and
   *  ticks down the minimap, rather than the reader landing on one hit with no
   *  sense of the rest.
   *
   *  `line` is a HINT, not a coordinate, and null means "no particular line —
   *  just show me the term". The scan indexes the file on DISK while the
   *  editor holds cleanOnLoad output, so where that removed lines the two
   *  number the same document differently; the editor reconciles that against
   *  the buffer it actually has. */
  pendingReveal: { path: string; line: number | null; query?: string } | null;

  openFile: (tab: EditorTab) => void;
  closeTab: (path: string) => void;
  setActiveTab: (path: string) => void;
  updateTabContent: (path: string, content: string) => void;
  markTabClean: (path: string) => void;
  reloadTab: (path: string, content: string) => void;
  markExternallyModified: (
    path: string,
    stat: { added: number; removed: number },
    diskText: string,
  ) => void;
  markExternallyResolved: (path: string) => void;
  setEditorMode: (mode: EditorMode) => void;
  setChatPanelOpen: (open: boolean) => void;
  setWikilinksOpen: (open: boolean) => void;
  setHistoryOpen: (open: boolean) => void;
  setOutlineOpen: (open: boolean) => void;
  setEditorTopLine: (line: number) => void;
  setCursor: (cursor: { line: number; col: number; selected: number } | null) => void;
  setSearchMatches: (matches: { count: number; capped: boolean } | null) => void;
  setLiveFind: (find: LiveFind | null) => void;
  setCompareState: (state: CompareState | null) => void;
  clearCompare: () => void;
  /** Re-point an open tab after its file was renamed or moved. */
  rekeyTab: (oldPath: string, newPath: string) => void;
  snapshotPreTransfer: (path: string, content: string, wasDirty: boolean) => void;
  restorePreTransfer: (path: string) => void;
  setSavePanelOpen: (open: boolean) => void;
  requestReveal: (path: string, line: number | null, query?: string) => void;
  clearReveal: () => void;
}

/** New snapshots map without `path` — shared by every clearing site. */
/** Move a snapshot to its new key. dropSnapshot was the only mutator here,
 *  and dropping on rename would lose an in-flight hunk transfer. */
function renameSnapshot(
  snaps: Record<string, { content: string; wasDirty: boolean }>,
  oldPath: string,
  newPath: string,
): Record<string, { content: string; wasDirty: boolean }> {
  if (!(oldPath in snaps)) return snaps;
  const next = { ...snaps };
  next[newPath] = next[oldPath];
  delete next[oldPath];
  return next;
}

function dropSnapshot(
  snaps: Record<string, { content: string; wasDirty: boolean }>,
  path: string | null,
): Record<string, { content: string; wasDirty: boolean }> {
  if (!path || !(path in snaps)) return snaps;
  const next = { ...snaps };
  delete next[path];
  return next;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  tabs: [],
  activeTabPath: null,
  // Default to Live (Obsidian-style inline render WHILE editing) now that it renders
  // headings/lists/tables/mermaid/images/checkboxes and reveals raw source on the
  // active line. Structured non-markdown files steer this global mode at tab
  // activation via modeOverrideFor above: code files force 'edit'; yaml (which has
  // first-class CodeMirror language support) only steps out of preview/split.
  editorMode: 'live',
  chatPanelOpen: false,
  wikilinksOpen: false,
  historyOpen: false,
  outlineOpen: false,
  editorTopLine: 0,
  cursor: null,
  searchMatches: null,
  liveFind: null,
  compareState: null,
  preTransferSnapshots: {},
  savePanelOpen: false,
  pendingReveal: null,

  openFile: (tab) => {
    // Mode steering (modeOverrideFor) runs on BOTH branches — re-activating an
    // existing tab must steer just like a fresh open, since the mode may have
    // moved while another tab was active. Centralized here (plus setActiveTab /
    // closeTab) so every activation path is covered; callers like
    // file-access-open.ts don't force modes themselves anymore.
    const existing = get().tabs.find((t) => t.path === tab.path);
    if (existing) {
      set((state) => ({
        activeTabPath: tab.path,
        ...modeOverrideFor(tab.path, state.editorMode),
      }));
    } else {
      // Store boundary is THE strip point: every entry path (tree click,
      // wikilink, OS open, git revert) yields a pure human-content doc.
      // The watcher baseline is captured HERE, from the same strip, so the
      // two can never disagree about what "unchanged" means.
      const stripped = cleanOnLoad(tab.content);
      const clean = { ...tab, content: stripped, diskContent: stripped };
      set((state) => ({
        tabs: [...state.tabs, clean],
        activeTabPath: tab.path,
        ...modeOverrideFor(tab.path, state.editorMode),
      }));
    }
  },

  closeTab: (path) => {
    dropState(path);
    set((state) => {
      const newTabs = state.tabs.filter((t) => t.path !== path);
      let newActive = state.activeTabPath;
      if (newActive === path) {
        const idx = state.tabs.findIndex((t) => t.path === path);
        newActive = newTabs[Math.min(idx, newTabs.length - 1)]?.path ?? null;
      }
      return {
        tabs: newTabs,
        activeTabPath: newActive,
        preTransferSnapshots: dropSnapshot(state.preTransferSnapshots, path),
        // Closing the last file ends the search with it.
        ...(newTabs.length === 0 ? { liveFind: null } : {}),
        ...modeOverrideFor(newActive, state.editorMode),
      };
    });
  },

  // ONE set(). EditorPane clears any compare whose path is not the active
  // tab, so re-keying the tabs and the compare across two renders would drop
  // the compare pane in between.
  //
  // Deliberately does NOT handle a rename that changes the tab's KIND
  // (.md -> .pdf). viewerKind is structural — EditorPane branches on it — so
  // a text buffer re-keyed onto a PDF path would be written over the PDF on
  // the next save. lib/file-ops.ts checks for that and replaces the tab.
  //
  // diskContent and the external-change fields carry over untouched: a
  // rename moves the bytes, it does not change them, so the watcher baseline
  // is still correct at the new path.
  rekeyTab: (oldPath, newPath) => {
    moveState(oldPath, newPath);
    set((state) => {
      if (!state.tabs.some((t) => t.path === oldPath)) return {};
      return {
        tabs: state.tabs.map((t) =>
          t.path === oldPath ? { ...t, path: newPath, title: tabTitleForPath(newPath) } : t,
        ),
        activeTabPath: state.activeTabPath === oldPath ? newPath : state.activeTabPath,
        compareState:
          state.compareState?.path === oldPath
            ? { ...state.compareState, path: newPath }
            : state.compareState,
        preTransferSnapshots: renameSnapshot(state.preTransferSnapshots, oldPath, newPath),
      };
    });
  },

  setActiveTab: (path) =>
    set((state) => ({
      activeTabPath: path,
      ...modeOverrideFor(path, state.editorMode),
    })),

  updateTabContent: (path, content) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.path === path ? { ...t, content, dirty: true } : t
      ),
    })),

  markTabClean: (path) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.path === path ? { ...t, dirty: false } : t
      ),
    })),

  // Strips at the store boundary like openFile — covers save-reload,
  // reload-from-disk, AND git revert (which reads raw file content).
  // Drops any pre-transfer snapshot for the path: a disk reload replaces
  // the baseline the snapshot was taken against, and restoring across it
  // would resurrect pre-reload content (and mis-mark the tab clean).
  // NOTE this is also the SAVE-path snapshot reset — saveFile routes
  // through reloadTab, so a save-in-diff establishes its new baseline here
  // (markTabClean has no callers).
  reloadTab: (path, content) =>
    set((state) => {
      const stripped = cleanOnLoad(content);
      return {
        tabs: state.tabs.map((t) =>
          t.path === path
            ? {
                ...t,
                content: stripped,
                // Adopting disk makes disk the new baseline, which is what
                // makes a self-write invisible to the watcher.
                diskContent: stripped,
                dirty: false,
                externallyModified: false,
                pendingDiskContent: undefined,
                externalWrites: 0,
                externalStat: undefined,
              }
            : t
        ),
        preTransferSnapshots: dropSnapshot(state.preTransferSnapshots, path),
      };
    }),

  markExternallyModified: (path, stat, diskText) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.path === path
          ? {
              ...t,
              externallyModified: true,
              pendingDiskContent: diskText,
              externalStat: stat,
              externalWrites: (t.externalWrites ?? 0) + 1,
            }
          : t
      ),
    })),

  // "Keep mine" path on the externally-modified banner — drops the
  // changed-on-disk flag without touching dirty or content. The user
  // accepts that the on-disk version differs and a future Save will
  // overwrite it. reloadTab is the opposite path (adopt the disk side).
  // Acknowledgement ADVANCES the baseline to the disk state just dismissed:
  // leave it behind and disk still differs, so the next event — an unrelated
  // daemon touch, a sync write — re-raises the banner within seconds.
  markExternallyResolved: (path) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.path === path
          ? {
              ...t,
              externallyModified: false,
              diskContent: t.pendingDiskContent ?? t.diskContent,
              pendingDiskContent: undefined,
              externalWrites: 0,
              externalStat: undefined,
            }
          : t
      ),
    })),

  setEditorMode: (mode) => set({ editorMode: mode }),
  setChatPanelOpen: (open) => set({ chatPanelOpen: open }),
  setWikilinksOpen: (open) => set({ wikilinksOpen: open }),
  setHistoryOpen: (open) => set({ historyOpen: open }),
  setOutlineOpen: (open) => set({ outlineOpen: open }),
  setEditorTopLine: (line) => set({ editorTopLine: line }),
  setCursor: (cursor) => set({ cursor }),
  setSearchMatches: (matches) => set({ searchMatches: matches }),
  setLiveFind: (find) => set((s) => (sameFind(s.liveFind, find) ? {} : { liveFind: find })),
  setCompareState: (state) => set({ compareState: state }),
  // Closing the compare session ends the restore affordance's lifetime —
  // the snapshot goes with it (v1 undo ruling: scoped to the session).
  clearCompare: () =>
    set((state) => ({
      compareState: null,
      preTransferSnapshots: dropSnapshot(
        state.preTransferSnapshots,
        state.compareState?.path ?? null
      ),
    })),

  snapshotPreTransfer: (path, content, wasDirty) =>
    set((state) =>
      path in state.preTransferSnapshots
        ? {} // slot existence IS the first-apply guard — never overwrite
        : { preTransferSnapshots: { ...state.preTransferSnapshots, [path]: { content, wasDirty } } }
    ),

  restorePreTransfer: (path) =>
    set((state) => {
      const snap = state.preTransferSnapshots[path];
      if (!snap) return {};
      return {
        tabs: state.tabs.map((t) =>
          t.path === path ? { ...t, content: snap.content, dirty: snap.wasDirty } : t
        ),
        preTransferSnapshots: dropSnapshot(state.preTransferSnapshots, path),
      };
    }),

  setSavePanelOpen: (open) => set({ savePanelOpen: open }),
  requestReveal: (path, line, query) => set({ pendingReveal: { path, line, query } }),
  clearReveal: () => set({ pendingReveal: null }),
}));
