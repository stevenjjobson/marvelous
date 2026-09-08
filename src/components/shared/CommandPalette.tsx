import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FileText, Folder, GitBranch, Library, Search, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useWorkspaceStore, temporaryWorkspaces } from '../../stores/workspaceStore';
import { viewerKindForPath } from '../../stores/editorStore';
import { useFuzzySearch } from '../../hooks/useFuzzySearch';
import { flattenTree } from '../../lib/file-index';
import { openFileAtLine } from '../../lib/reveal';
import { basename, collapseHome, normalizePath, samePath } from '../../lib/path';
import { compactCount, estimateTokens } from '../../lib/tokens';
import type { GitStatus, WorkspaceInfo } from '../../lib/types';

/** Mirrors of the Rust types in src-tauri/src/commands/search_commands.rs. */
interface ContentMatch {
  /** 0-based. */
  line: number;
  /** CHAR offset of the match within `text`, and its length in chars. */
  col: number;
  len: number;
  text: string;
}
interface FileMatches {
  path: string;
  title: string;
  /** The rows to show — one per matching line, capped. */
  matches: ContentMatch[];
  /** Complete counts, taken past the row cap, so the header can describe what
   *  was found even when the list under it is trimmed. */
  lines: number;
  occurrences: number;
}
interface FileStat {
  path: string;
  lines: number;
  chars: number;
  words: number;
}
interface SearchResponse {
  files: FileMatches[];
  filesScanned: number;
  totalMatches: number;
  truncated: boolean;
  elapsedMs: number;
}

// Module-level for useFuzzySearch index-memoization stability. The filename
// outweighs its folder so a query matching both ranks the file itself first —
// otherwise "lib" puts every file under src/lib above lib.ts.
const NAME_KEYS = [
  { name: 'name', weight: 3 },
  { name: 'dir', weight: 1 },
];

// The name list is a keyboard surface, not a browsing one: past ~50 rows you
// are better off typing another character than scrolling.
const MAX_NAME_RESULTS = 50;

// Once a scan has run, the names step aside. You asked a content question and
// its answer must not open below fifty filenames — the same fold that hid the
// action row, one step later.
const MAX_NAMES_WITH_CONTENT = 5;

// Ctrl+1..9 only. Ten would need two keystrokes for the last one, which is
// slower than pressing ↓ once.
const MAX_NUMBERED = 9;

// Fixed column widths, so the list reads DOWN as well as across. Right-aligned
// numbers that each start wherever the text before them happened to end are
// four separate facts; in a column they are one comparison. Sized for the
// widest realistic value ("123.4k lines", "~123.4k tokens") rather than the
// common one, because a column that reflows when one row is large is not a
// column.
const COL_DIR = 'w-[176px] shrink-0 truncate';
const COL_LINES = 'w-[74px] shrink-0 text-right tabular-nums';
const COL_TOKENS = 'w-[92px] shrink-0 text-right tabular-nums';

// The corpus is refreshed when the palette opens, but Ctrl+K → Esc → Ctrl+K
// should not re-walk a large vault three times. Throttled HERE rather than
// inside refreshTree, which file operations also call and genuinely need
// unthrottled.
const REFRESH_THROTTLE_MS = 2000;
let lastCorpusRefresh = 0;

type Row =
  | { kind: 'look'; key: string; path: string; name: string; summary: string; status: GitStatus | null | undefined; vault: boolean; index: number }
  | { kind: 'file'; key: string; path: string; name: string; dir: string }
  | { kind: 'action'; key: string }
  | { kind: 'head'; key: string; path: string; title: string; story: string }
  | { kind: 'more'; key: string; label: string; indent?: boolean }
  | { kind: 'hit'; key: string; path: string; line: number; col: number; len: number; text: string };

/**
 * Ctrl+K — where am I, where else can I go, and find me a thing.
 *
 * With an empty query this is a SCOPE PICKER: the folder you are in, and the
 * other folders you could be in, reachable by Ctrl+1..9 before you have typed
 * anything. The moment you type it becomes the file finder and all of that
 * disappears — so there is no mode to be in, and ↵ keeps one meaning
 * throughout: activate what is selected.
 *
 * Layered at z-150: above the context menu, below AppDialog and
 * LinkUpdateReview. This is navigation, not a decision, so anything that DOES
 * demand a decision covers it.
 */
export function CommandPalette() {
  const open = useAppStore((s) => s.paletteOpen);
  // Mounted only while open, so query, results and selection can never
  // survive a close.
  return open ? <Palette /> : null;
}

/** The card's identity line: what git makes of this folder. */
function branchChip(git: GitStatus): string {
  const where = `${git.branch}${git.is_worktree ? ' (worktree)' : ''}`;
  return `${where} · ${git.is_clean ? 'clean' : `${git.uncommitted_count} uncommitted`}`;
}

/** Where this folder sits — the question "am I where I think I am", answered
 *  in the terms that distinguish a repo root from a folder buried in one. */
function positionLine(ws: WorkspaceInfo): string {
  if (!ws.git) return 'folder';
  const root = normalizePath(ws.git.repo_root);
  const here = normalizePath(ws.path);
  if (samePath(root, here)) return 'repository root';
  return `in ${basename(root)} · ${here.slice(root.length + 1)}`;
}

/** What the highlighted row IS. A hit's text is the WINDOW the scan returned,
 *  not necessarily the whole line, so the ellipses it may carry are stripped —
 *  they are a display artifact and would paste as one. */
function rowText(row: Row | undefined): string | null {
  if (!row) return null;
  if (row.kind === 'file' || row.kind === 'look') return row.name;
  if (row.kind === 'hit') return row.text.replace(/^…|…$/g, '').trim();
  return null;
}

/** Where the highlighted row LIVES. A hit carries its line, because
 *  `path:line` is the addressable form — the same one the row's tooltip
 *  already shows, and what a terminal or a message wants. */
function rowPath(row: Row | undefined): string | null {
  if (!row) return null;
  if (row.kind === 'file' || row.kind === 'look') return row.path;
  if (row.kind === 'hit') return `${row.path}:${row.line + 1}`;
  return null;
}

/** A key cap, matching the shortcut popover's kbd styling so keys look like
 *  the same thing in both places they appear. */
function Key({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="shrink-0 px-1 py-[1px] text-[9px] font-mono rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] text-[var(--color-text-secondary)]">
      {children}
    </kbd>
  );
}

/** One footer hint: the key, then what it does. Tight inside the pair and
 *  loose between them, so the grouping is carried by spacing rather than by
 *  punctuation the eye has to decode. */
function Hint({ keys, children }: { keys: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1 shrink-0">
      <Key>{keys}</Key>
      <span>{children}</span>
    </span>
  );
}

/** The file a row names, when copying its whole contents would mean anything.
 *  A PDF is in the tree because it RENDERS — read_file would reject it, and a
 *  hint offering something that cannot work is worse than no hint. */
function rowFilePath(row: Row | undefined): string | null {
  if (!row) return null;
  if (row.kind !== 'file' && row.kind !== 'hit') return null;
  return viewerKindForPath(row.path) === 'pdf' ? null : row.path;
}

/**
 * What was found in one file, as a sentence rather than a number.
 *
 * Matches and lines are different counts and can legitimately differ — a line
 * holding the term twice is one place to go and two matches — so a bare number
 * would mean whichever of the two the reader happened to assume, and would
 * disagree with the status bar's count once the file is open. Saying both,
 * and only when they differ, makes the relationship the point instead of the
 * discrepancy.
 */
function matchStory(f: FileMatches): string {
  const m = `${f.occurrences.toLocaleString()} ${f.occurrences === 1 ? 'match' : 'matches'}`;
  if (f.occurrences === f.lines) return m;
  return `${m} in ${f.lines.toLocaleString()} lines`;
}

/** One look-in row's right-hand summary, in the bar's own vocabulary. */
function lookSummary(status: GitStatus | null | undefined, vault: boolean, temporary: boolean): string {
  const parts: string[] = [];
  if (temporary) parts.push('temporary');
  if (vault) parts.push('vault');
  if (status) {
    parts.push(`${status.branch}${status.is_worktree ? ' (worktree)' : ''}`);
    parts.push(status.is_clean ? 'clean' : `${status.uncommitted_count} uncommitted`);
  } else {
    parts.push('not tracked');
  }
  return parts.join(' · ');
}

function Palette() {
  const tree = useWorkspaceStore((s) => s.tree);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const homeDir = useWorkspaceStore((s) => s.homeDir);
  const pins = useWorkspaceStore((s) => s.pinnedWorkspaces);
  const rawTemps = useWorkspaceStore((s) => s.tempWorkspaces);
  const pinStatuses = useWorkspaceStore((s) => s.pinStatuses);
  const pinVaults = useWorkspaceStore((s) => s.pinVaults);
  // Seeded when opened from the status bar's last-search button; empty for
  // every other door. Read once at mount and cleared in the focus effect.
  const [query, setQuery] = useState(() => useAppStore.getState().paletteSeed ?? '');
  // -1 means nothing chosen yet, which is the landing state's whole point:
  // Ctrl+K then ↵ as muscle memory must not activate row 1 and silently
  // switch workspace.
  const [selected, setSelected] = useState(-1);
  const [content, setContent] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Copying is silent by nature — the confirmation is the only evidence it
  // happened at all.
  const [flash, setFlash] = useState<{ text: string; ok: boolean } | null>(null);
  const flashTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Identifies the in-flight scan. A response whose id is no longer current
  // was superseded while it walked, and is dropped rather than rendered
  // against a query that has moved on.
  const requestRef = useRef(0);

  const close = () => useAppStore.getState().setPaletteOpen(false);

  const say = (text: string, ok = true) => {
    setFlash({ text, ok });
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1500);
  };
  useEffect(() => () => { if (flashTimer.current) window.clearTimeout(flashTimer.current); }, []);

  // Whatever was in the box when the palette closed is what you last searched
  // for. Recording only the content SCAN was too narrow: finding a file by
  // name is a search too, and is much the commoner one — so the status bar sat
  // there showing nothing after the case that happens most.
  // Size counts per file, filled in behind the list. Null marks a file that
  // could not be counted, so a failure is remembered rather than re-requested
  // on every keystroke. Cleared with the palette, so a file edited between
  // openings is counted afresh.
  const statsRef = useRef(new Map<string, { lines: number; tokens: number } | null>());
  const [, bumpStats] = useState(0);

  const queryRef = useRef(query);
  useEffect(() => { queryRef.current = query; }, [query]);
  useEffect(() => () => {
    if (queryRef.current.trim()) useAppStore.getState().setLastSearch(queryRef.current);
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
    // Selected, not appended to: a resumed term is a starting point you can
    // type straight over. Harmless on the empty case.
    inputRef.current?.select();
    useAppStore.getState().setPaletteSeed(null);
    // Nothing re-walks the tree when another tool writes to the folder — the
    // watcher covers open tabs only (roadmap item 5). Refreshing on open is
    // the cheapest honest answer: the corpus we already have renders
    // immediately and is replaced the moment this walk lands.
    const now = Date.now();
    if (now - lastCorpusRefresh > REFRESH_THROTTLE_MS) {
      lastCorpusRefresh = now;
      void useWorkspaceStore.getState().refreshTree();
    }
  }, []);

  // Escape on the window rather than the container: the input is autofocused,
  // but a click on a result button moves focus out of it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const entries = useMemo(
    () => (workspace ? flattenTree(tree, workspace.path) : []),
    [tree, workspace],
  );
  const names = useFuzzySearch(entries, query, { keys: NAME_KEYS }).slice(0, MAX_NAME_RESULTS);
  const searchable = query.trim().length > 0;

  // Everywhere else you could be: the bar's own chips, minus the one you are
  // standing on. Derived outside the selector — see WorkspacePins for why a
  // fresh array from a zustand selector is a render loop.
  const looks = useMemo(() => {
    const temps = temporaryWorkspaces({ pinnedWorkspaces: pins, tempWorkspaces: rawTemps });
    const here = workspace?.path ?? '';
    // NOT truncated to the nine that get a number: a tenth workspace would
    // vanish from the list rather than merely lose its shortcut. Numbering
    // stops at nine; reachability does not.
    return [...pins, ...temps]
      .filter((p) => !samePath(p, here))
      .map((path, i) => ({
        path,
        name: basename(path),
        status: pinStatuses[path],
        vault: !!pinVaults[path],
        temporary: temps.some((t) => samePath(t, path)),
        index: i,
      }));
  }, [pins, rawTemps, workspace, pinStatuses, pinVaults]);

  const rows = useMemo<Row[]>(() => {
    // Landing state: the scope picker, and nothing else. A file list here
    // would be an arbitrary 50 of them — too long to scan, too short to
    // browse, and not an answer to any question you have on opening.
    if (!searchable) {
      return looks.map((l) => ({
        kind: 'look',
        key: `w:${l.path}`,
        path: l.path,
        name: l.name,
        summary: lookSummary(l.status, l.vault, l.temporary),
        status: l.status,
        vault: l.vault,
        index: l.index,
      }));
    }
    // The action row leads. It used to sit BELOW the name matches, which made
    // it row 51 on a query matching fifty filenames — past the fold, in a list
    // you would have to scroll to discover that searching contents was even
    // offered. Leading it costs nothing: selection still defaults to the first
    // FILE row, so Enter opens a file exactly as before, and the expensive half
    // is still a row you choose rather than one that runs itself.
    const out: Row[] = [{ kind: 'action', key: 'action' }];

    // Content results come SECOND — directly under the row that produced them.
    // Before a scan there are none and the names take the space; after one, the
    // answer to the question you actually asked leads.
    for (const f of content?.files ?? []) {
      out.push({ kind: 'head', key: `h:${f.path}`, path: f.path, title: f.title, story: matchStory(f) });
      for (const m of f.matches) {
        out.push({ kind: 'hit', key: `m:${f.path}:${m.line}`, path: f.path, ...m });
      }
      // The rows stop at the cap; saying so is the difference between a list
      // that is trimmed and a list that quietly claims to be complete.
      const hidden = f.lines - f.matches.length;
      if (hidden > 0) {
        out.push({
          kind: 'more',
          key: `x:${f.path}`,
          // Indented to sit under the hit text it is counting, past the
          // line-number column. The names tail below counts a whole GROUP and
          // is not indented, so the two read as different scopes.
          label: `+ ${hidden.toLocaleString()} more ${hidden === 1 ? 'line' : 'lines'} in this file`,
          indent: true,
        });
      }
    }

    // Names last once content is showing, and capped — they are context at
    // that point, not the answer. The count of what is hidden is stated for
    // the same reason a trimmed file list states it.
    const shownNames = content ? names.slice(0, MAX_NAMES_WITH_CONTENT) : names;
    for (const n of shownNames) out.push({ kind: 'file', key: `f:${n.path}`, ...n });
    const hiddenNames = names.length - shownNames.length;
    if (hiddenNames > 0) {
      out.push({
        kind: 'more',
        key: 'x:names',
        label: `+ ${hiddenNames} more ${hiddenNames === 1 ? 'filename match' : 'filename matches'}`,
      });
    }
    return out;
  }, [names, searchable, content, looks]);

  // A file header is a label, not a destination — the line under it is. So is
  // the "more" tail, which reports what is missing rather than offering it.
  const isTarget = (r: Row | undefined) => !!r && r.kind !== 'head' && r.kind !== 'more';
  // Negative stays negative: that is "nothing selected", not "clamp me to the
  // first row". The tree refresh landing mid-type can otherwise shorten the
  // list under a selection that was valid a moment ago, so a positive index
  // is still clamped at the point of use rather than trusted.
  const sel = selected < 0 ? -1 : isTarget(rows[selected]) ? selected : rows.findIndex(isTarget);

  // Results for the previous query would be a lie about this one. Bumping the
  // request id ORPHANS a scan that is still walking: the generation guard on
  // its own only protects against a newer scan overtaking an older one, and
  // the commoner case is typing another character while one is in flight —
  // which would otherwise land old results under a new query.
  useEffect(() => {
    requestRef.current += 1;
    // Typing selects the first match, as it always has. Clearing back to
    // empty returns to the landing state's deliberate no-selection.
    // 1, not 0: the action row is index 0 now, and Enter must still open the
    // top file rather than launch a scan. With no name matches, rows[1] does
    // not exist and the clamp falls back to the action row — which is then the
    // only thing worth doing.
    setSelected(query.trim().length > 0 ? 1 : -1);
    setContent(null);
    setSearching(false);
    setError(null);
  }, [query]);

  // When a scan lands, move to its first hit so Enter opens a result rather
  // than re-running the search that just produced it.
  useEffect(() => {
    if (!content) return;
    const first = rows.findIndex((r) => r.kind === 'hit');
    if (first >= 0) setSelected(first);
    // `rows` is deliberately not a dependency: this reacts to the scan
    // landing, not to every re-derivation of the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-row="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  // Counts arrive AFTER the rows, never as a condition of showing them: the
  // list is useful the instant it renders, and a column that fills in a beat
  // later costs nothing, while a list that waited for one would feel slow on
  // every keystroke. Debounced so a burst of typing asks once.
  useEffect(() => {
    const wanted = rows
      .filter((r) => r.kind === 'file' || r.kind === 'head')
      .map((r) => r.path)
      .filter((p) => !statsRef.current.has(p));
    if (wanted.length === 0) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void invoke<FileStat[]>('file_stats', { paths: wanted })
        .then((stats) => {
          if (!live) return;
          for (const s of stats) {
            statsRef.current.set(s.path, { lines: s.lines, tokens: estimateTokens(s.chars, s.words) });
          }
          // Whatever did not come back cannot be counted — remember that too,
          // or every render asks again for the same unreadable file.
          for (const p of wanted) if (!statsRef.current.has(p)) statsRef.current.set(p, null);
          bumpStats((n) => n + 1);
        })
        .catch(() => {});
    }, 150);
    return () => { live = false; window.clearTimeout(timer); };
  }, [rows]);

  /** The two size numbers as SEPARATE cells, so they can be given fixed
   *  columns and read down the list rather than across one row. Null when the
   *  file could not be counted — never a zero, which would read as a fact. */
  const sizeOf = (path: string): { lines: string; tokens: string } | null => {
    const s = statsRef.current.get(path);
    if (!s) return null;
    return { lines: `${compactCount(s.lines)} lines`, tokens: `~${compactCount(s.tokens)} tokens` };
  };

  const runContentSearch = async () => {
    if (!searchable || searching) return;
    const id = ++requestRef.current;
    setSearching(true);
    setError(null);
    // Recorded on the ACT, not on the outcome — a search that found nothing is
    // still the thing you were looking for, and is exactly what you would want
    // to resume and widen.
    useAppStore.getState().setLastSearch(query);
    try {
      // Not trimmed: a query of "  the  " is a legitimate thing to look for,
      // and only the decision to OFFER the scan keys on there being non-blank
      // text at all.
      const res = await invoke<SearchResponse>('search_workspace', {
        query,
        caseSensitive: false,
      });
      if (requestRef.current === id) setContent(res);
    } catch (err) {
      if (requestRef.current === id) setError(String(err));
    } finally {
      if (requestRef.current === id) setSearching(false);
    }
  };

  /** Go there and STAY OPEN: the card re-renders, the corpus repoints, and
   *  you type. One gesture to choose where, then the search. */
  const lookIn = (path: string) => {
    // Back to no selection: the list you are looking at is about to describe a
    // different place, and carrying a highlight across would leave it sitting
    // on whichever folder happened to take that row.
    setSelected(-1);
    void useWorkspaceStore.getState().openWorkspaceAndRemember(path).catch((err) => {
      setError(`Could not open ${basename(path)} — ${err}`);
    });
  };

  const activate = (row: Row) => {
    // Both kinds carry the term. You searched for a word; where it appears in
    // whatever you open is the thing you wanted to know, and which KIND of row
    // you happened to click is an internal distinction with no meaning to a
    // reader — a filename and its contents can both contain the same word.
    // The editor drops the term if the document does not actually contain it,
    // so a name that matched a word the file never uses opens quietly.
    if (row.kind === 'file') {
      // No line: opening a file by name is not being sent anywhere in it.
      void openFileAtLine(row.path, null, query);
      close();
    } else if (row.kind === 'hit') {
      // The same string the scan matched on, so the editor's highlights agree
      // with the row that sent you there rather than nearly agreeing.
      void openFileAtLine(row.path, row.line, query);
      close();
    } else if (row.kind === 'action') {
      void runContentSearch();
    } else if (row.kind === 'look') {
      lookIn(row.path);
    }
  };

  /** Next selectable row in `dir`, skipping the file headers. From -1 an
   *  ArrowDown lands on the first row, which is how the landing state is
   *  entered without ever auto-selecting anything. */
  const step = (dir: 1 | -1) => {
    for (let i = sel + dir; i >= 0 && i < rows.length; i += dir) {
      if (isTarget(rows[i])) {
        setSelected(i);
        return;
      }
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Ctrl+1..9 picks a look-in row without arrowing to it — the whole point
    // of showing the options before you type. preventDefault regardless:
    // WebView2 treats these as tab accelerators. No Prec.highest fight here,
    // unlike Ctrl+K — the palette's own input holds focus while it is open,
    // so CodeMirror's keymap is not in the dispatch path at all.
    if (e.ctrlKey && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const target = rows[Number(e.key) - 1];
      if (target?.kind === 'look') activate(target);
      return;
    }
    // Take what is highlighted without opening it. Ctrl+C for the thing,
    // Alt+C for where it lives.
    //
    // Alt+C rather than Ctrl+Shift+C for the path: this app builds with
    // Tauri's `devtools` feature, and Ctrl+Shift+C is Chromium's
    // inspect-element accelerator — a browser-shell binding that
    // preventDefault cannot reach from inside the page.
    //
    // Keyed on e.code, not e.key: a chord's `key` is what the LAYOUT produces
    // under those modifiers, which is not reliably "c" once Alt and Shift are
    // held. `code` is the physical key, which is what a shortcut means.
    if (e.code === 'KeyC' && !e.metaKey) {
      // Contents — the whole file, read on demand.
      if (e.altKey && e.shiftKey && !e.ctrlKey) {
        const path = rowFilePath(rows[sel]);
        if (!path) return;
        e.preventDefault();
        void invoke<string>('read_file', { path })
          .then((text) => navigator.clipboard.writeText(text))
          .then(() => say('Copied contents'))
          .catch(() => say('Could not read that file', false));
        return;
      }
      // Where it lives.
      if (e.altKey && !e.ctrlKey && !e.shiftKey) {
        const path = rowPath(rows[sel]);
        if (!path) return;
        e.preventDefault();
        void navigator.clipboard.writeText(path).then(() => say('Copied path'));
        return;
      }
      // What it is.
      if (e.ctrlKey && !e.altKey && !e.shiftKey) {
        // Native copy wins when text is selected in the query field: you meant
        // the characters you highlighted, not the row underneath them.
        const el = inputRef.current;
        if (el && el.selectionStart !== el.selectionEnd) return;
        const text = rowText(rows[sel]);
        if (!text) return;
        e.preventDefault();
        void navigator.clipboard.writeText(text).then(() => say('Copied'));
        return;
      }
    }
    // Ctrl+Enter runs the content scan without arrowing to its row at all —
    // the keyboard equivalent of the row leading the list.
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      void runContentSearch();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'Enter' && sel >= 0 && rows[sel]) {
      e.preventDefault();
      activate(rows[sel]);
    }
  };

  const current = sel >= 0 ? rows[sel] : undefined;
  const fileCount = `${entries.length.toLocaleString()} ${entries.length === 1 ? 'file' : 'files'}`;
  const hereIsVault = !!Object.entries(pinVaults).find(([p, v]) => v && samePath(p, workspace?.path ?? ''));

  return (
    <div
      className="fixed inset-0 z-[150] bg-[var(--color-bg-overlay,rgba(0,0,0,0.5))] flex items-start justify-center pt-[15vh]"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div
        // Wider and taller than it was: the rows now carry a size column as
        // well as a folder, and the footer's key caps need room the old width
        // was taking from the scan stats.
        className="w-[820px] max-w-[92vw] max-h-[72vh] flex flex-col overflow-hidden bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-lg)] shadow-2xl"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--color-border)]">
          <Search size={14} className="shrink-0 text-[var(--color-text-muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            placeholder="Just start typing…"
            className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]"
          />
          {query && (
            <button
              onClick={() => { setQuery(''); inputRef.current?.focus(); }}
              title="Clear"
              className="shrink-0 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Identity card — display only, never in the selection cycle. Every
            value here is already in the store, so it costs no I/O; the actions
            a folder affords live in the bar's context menu, where they already
            work the same way everywhere else. */}
        {!searchable && workspace && (
          <div className="px-4 py-2.5 flex flex-col gap-0.5 border-b border-[var(--color-border)]">
            <div className="flex items-baseline gap-2">
              {hereIsVault && <Library size={12} className="shrink-0 self-center text-[var(--color-text-secondary)]" />}
              <span className="text-[13px] font-medium text-[var(--color-text-primary)] truncate">
                {workspace.name}
              </span>
              {workspace.git && (
                <span className={`ml-auto shrink-0 text-[10px] ${workspace.git.is_clean ? 'text-[var(--color-success)]' : 'text-[var(--color-warning)]'}`}>
                  {branchChip(workspace.git)}
                </span>
              )}
            </div>
            <span className="text-[10px] text-[var(--color-text-muted)] truncate" title={workspace.path}>
              {collapseHome(workspace.path, homeDir)}
            </span>
            <div className="flex items-baseline gap-2 text-[10px] text-[var(--color-text-secondary)]">
              <span className="truncate">{positionLine(workspace)}</span>
              <span className="ml-auto shrink-0 text-[var(--color-text-muted)]">{fileCount}</span>
            </div>
          </div>
        )}

        <div ref={listRef} className="flex-1 overflow-y-auto">
          {!searchable && rows.length > 0 && (
            <span className="block px-4 pt-2 pb-1 text-[9px] uppercase tracking-wider text-[var(--color-text-muted)] font-medium">
              Look in
            </span>
          )}
          {/* Said even when the action row is present: otherwise a query that
              matches no filename shows only "Search contents", which reads as
              a menu rather than as an answer to what was asked. */}
          {searchable && names.length === 0 && (
            <p className="px-4 py-4 text-center text-[11px] italic text-[var(--color-text-muted)]">
              {entries.length === 0
                ? 'Nothing to search — this workspace has no files the tree can show.'
                : 'No file matches that name.'}
            </p>
          )}
          {rows.map((row, i) => {
            if (row.kind === 'head') {
              const headSize = sizeOf(row.path);
              return (
                <div
                  key={row.key}
                  title={row.path}
                  className="flex items-center gap-2.5 px-4 pt-2.5 pb-1 text-[10px] normal-case tracking-normal text-[var(--color-text-muted)]"
                >
                  <FileText size={11} className="shrink-0" />
                  <span className="flex-1 min-w-0 truncate text-[11px] text-[var(--color-text-secondary)]">
                    {row.title}
                  </span>
                  {/* The story takes the folder column's slot so the two size
                      columns stay where the file rows above put them — one
                      grid down the whole list, not two that nearly line up. */}
                  <span className={COL_DIR}>{row.story}</span>
                  <span className={COL_LINES}>{headSize?.lines}</span>
                  <span className={COL_TOKENS}>{headSize?.tokens}</span>
                </div>
              );
            }

            if (row.kind === 'more') {
              return (
                <div
                  key={row.key}
                  className={`px-4 py-0.5 text-[10px] italic text-[var(--color-text-muted)] ${row.indent ? 'pl-[68px]' : ''}`}
                >
                  {row.label}
                </div>
              );
            }

            const active = i === sel;
            const base = `w-full flex items-center gap-2.5 px-4 text-left cursor-pointer transition-colors
              ${active ? 'bg-[var(--color-accent-muted)]' : 'hover:bg-[var(--color-bg-hover)]'}`;

            if (row.kind === 'look') {
              const Glyph = row.vault ? Library : row.status ? GitBranch : Folder;
              const tone = !row.status
                ? 'text-[var(--color-text-secondary)]'
                : row.status.is_clean
                  ? 'text-[var(--color-success)]'
                  : 'text-[var(--color-warning)]';
              return (
                <button key={row.key} data-row={i} onClick={() => activate(row)} title={row.path} className={`${base} py-1.5`}>
                  {row.index < MAX_NUMBERED ? (
                    <span className="shrink-0 w-4 text-[10px] tabular-nums text-[var(--color-text-muted)]">
                      {row.index + 1}
                    </span>
                  ) : (
                    <span className="shrink-0 w-4" />
                  )}
                  <Glyph size={13} className={`shrink-0 ${tone}`} />
                  <span className="text-[12px] text-[var(--color-text-primary)] truncate">{row.name}</span>
                  <span className="ml-auto min-w-0 shrink pl-3 text-[10px] text-[var(--color-text-muted)] truncate">
                    {row.summary}
                  </span>
                </button>
              );
            }

            if (row.kind === 'action') {
              return (
                <button key={row.key} data-row={i} onClick={() => activate(row)} className={`${base} py-2 border-b border-[var(--color-border)]`}>
                  <Search size={13} className="shrink-0 text-[var(--color-accent)]" />
                  <span className="text-[12px] text-[var(--color-text-secondary)] truncate">
                    {searching ? (
                      <>Searching file contents…</>
                    ) : (
                      <>Search contents for <span className="text-[var(--color-text-primary)]">{query}</span></>
                    )}
                  </span>
                </button>
              );
            }

            if (row.kind === 'hit') {
              return (
                <button
                  key={row.key}
                  data-row={i}
                  onClick={() => activate(row)}
                  title={`${row.path}:${row.line + 1}`}
                  className={`${base} py-1`}
                >
                  <span className="shrink-0 w-9 text-right text-[10px] tabular-nums text-[var(--color-text-muted)]">
                    {row.line + 1}
                  </span>
                  <span className="min-w-0 truncate font-mono text-[11px] text-[var(--color-text-secondary)]">
                    <Marked text={row.text} col={row.col} len={row.len} />
                  </span>
                </button>
              );
            }

            const size = sizeOf(row.path);
            return (
              <button
                key={row.key}
                data-row={i}
                onClick={() => activate(row)}
                title={row.path}
                className={`${base} py-1.5`}
              >
                <FileText size={13} className="shrink-0 text-[var(--color-text-muted)]" />
                {/* The name takes whatever the columns leave. Everything to
                    its right is fixed, so a long filename shortens itself
                    rather than shoving the numbers out of line. */}
                <span className="flex-1 min-w-0 text-[12px] text-[var(--color-text-primary)] truncate">{row.name}</span>
                <span className={`${COL_DIR} text-[10px] text-[var(--color-text-muted)]`}>{row.dir}</span>
                <span className={`${COL_LINES} text-[10px] text-[var(--color-text-muted)]`}>{size?.lines}</span>
                <span className={`${COL_TOKENS} text-[10px] text-[var(--color-text-muted)]`}>{size?.tokens}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-2 text-[10px] text-[var(--color-text-muted)] bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
          <span className="flex items-center gap-3 shrink-0">
            {!searchable && rows.length > 0 && (
              <Hint keys={`Ctrl+1${rows.length > 1 ? `–${Math.min(rows.length, MAX_NUMBERED)}` : ''}`}>
                Look in
              </Hint>
            )}
            {/* No ↑↓ or Esc hint. Both are universal in a palette, and key
                caps cost real width — spending it on the two things nobody
                needs told squeezed the scan stats on the right into nothing.
                What is left is what you could not guess. Both still appear in
                the shortcuts popover. */}
            {/* Omitted entirely when nothing is selected: on the landing state
                Enter really does nothing, and a hint that promises otherwise
                is worse than no hint. */}
            {sel >= 0 && (
              <Hint keys="↵">
                {current?.kind === 'action' ? 'Search' : current?.kind === 'look' ? 'Look in' : 'Open'}
              </Hint>
            )}
            {/* One "Copy" lead-in over three legs rather than the word three
                times, and a divider before it so the group reads as one thing.
                Each leg appears only if it would do something — the action row
                has none of them, a folder has no contents, and a PDF cannot be
                read as text. */}
            {searchable && !content && <Hint keys="Ctrl+↵">Search contents</Hint>}
            {(rowText(current) || rowPath(current)) && (
              <span className="flex items-center gap-2.5 shrink-0 pl-3 border-l border-[var(--color-border)]">
                <span className="text-[var(--color-text-muted)]">Copy</span>
                {rowText(current) && (
                  <Hint keys="Ctrl+C">{current?.kind === 'hit' ? 'line' : 'name'}</Hint>
                )}
                {rowPath(current) && <Hint keys="Alt+C">path</Hint>}
                {rowFilePath(current) && <Hint keys="⇧Alt+C">contents</Hint>}
              </span>
            )}
          </span>
          <span className="truncate text-right">
            {flash ? (
              <span className={flash.ok ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'}>
                {flash.text}
              </span>
            ) : error ? (
              <span className="text-[var(--color-error)]">{error}</span>
            ) : content ? (
              <>
                {content.totalMatches} in {content.files.length}{' '}
                {content.files.length === 1 ? 'file' : 'files'} · {content.filesScanned} scanned ·{' '}
                {content.elapsedMs} ms
                {content.truncated && (
                  <span className="text-[var(--color-warning)]"> · capped</span>
                )}
              </>
            ) : searchable ? (
              <>{fileCount}</>
            ) : null}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * The matched span, highlighted from the offsets the scan reported rather than
 * by searching the line again — the two sides cannot then disagree about what
 * matched. Spread rather than `slice`: the backend counted Unicode scalar
 * values, and a JS string slices in UTF-16 units, so an emoji earlier in the
 * line would shift every offset after it.
 */
function Marked({ text, col, len }: { text: string; col: number; len: number }) {
  const chars = [...text];
  return (
    <>
      {chars.slice(0, col).join('')}
      <span className="rounded-[2px] bg-[var(--color-accent-muted)] text-[var(--color-accent)]">
        {chars.slice(col, col + len).join('')}
      </span>
      {chars.slice(col + len).join('')}
    </>
  );
}
