import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FileText, Search, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useFileOperations } from '../../hooks/useFileOperations';
import { useFuzzySearch } from '../../hooks/useFuzzySearch';
import { flattenTree } from '../../lib/file-index';
import { openFileAtLine } from '../../lib/reveal';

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
  matches: ContentMatch[];
  more: boolean;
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

type Row =
  | { kind: 'file'; key: string; path: string; name: string; dir: string }
  | { kind: 'action'; key: string }
  | { kind: 'head'; key: string; path: string; title: string; count: number; more: boolean }
  | { kind: 'hit'; key: string; path: string; line: number; col: number; len: number; text: string };

/**
 * Ctrl+K — find a file by name, or scan the workspace for text inside files.
 *
 * The two halves share one surface but not one cost, and the palette says so
 * rather than hiding it: names filter live off a corpus already in memory,
 * while contents need a walk that reads every file, so that one waits behind
 * an action row you have to choose. Enter therefore always means "activate
 * what is selected" — there is no second shortcut and no hidden mode.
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

function Palette() {
  const tree = useWorkspaceStore((s) => s.tree);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const { openFileInEditor } = useFileOperations();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [content, setContent] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Identifies the in-flight scan. A response whose id is no longer current
  // was superseded while it walked, and is dropped rather than rendered
  // against a query that has moved on.
  const requestRef = useRef(0);

  const close = () => useAppStore.getState().setPaletteOpen(false);

  useEffect(() => {
    inputRef.current?.focus();
    // Nothing re-walks the tree when another tool writes to the folder — the
    // watcher covers open tabs only (roadmap item 5). Refreshing on open is
    // the cheapest honest answer: the corpus we already have renders
    // immediately and is replaced the moment this walk lands.
    void useWorkspaceStore.getState().refreshTree();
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

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = names.map((n) => ({ kind: 'file', key: `f:${n.path}`, ...n }));
    if (searchable) out.push({ kind: 'action', key: 'action' });
    for (const f of content?.files ?? []) {
      out.push({
        kind: 'head',
        key: `h:${f.path}`,
        path: f.path,
        title: f.title,
        count: f.matches.length,
        more: f.more,
      });
      for (const m of f.matches) {
        out.push({ kind: 'hit', key: `m:${f.path}:${m.line}`, path: f.path, ...m });
      }
    }
    return out;
  }, [names, searchable, content]);

  // A file header is a label, not a destination — the line under it is.
  const isTarget = (r: Row | undefined) => !!r && r.kind !== 'head';
  // The tree refresh landing mid-type can shorten the list under a selection
  // that was valid a moment ago, so the index is clamped at the point of use
  // rather than trusted.
  const sel = isTarget(rows[selected]) ? selected : rows.findIndex(isTarget);

  // Results for the previous query would be a lie about this one. Bumping the
  // request id ORPHANS a scan that is still walking: the generation guard on
  // its own only protects against a newer scan overtaking an older one, and
  // the commoner case is typing another character while one is in flight —
  // which would otherwise land old results under a new query.
  useEffect(() => {
    requestRef.current += 1;
    setSelected(0);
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

  const runContentSearch = async () => {
    if (!searchable || searching) return;
    const id = ++requestRef.current;
    setSearching(true);
    setError(null);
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

  const activate = (row: Row) => {
    if (row.kind === 'file') {
      void openFileInEditor(row.path);
      close();
    } else if (row.kind === 'hit') {
      void openFileAtLine(row.path, row.line);
      close();
    } else if (row.kind === 'action') {
      void runContentSearch();
    }
  };

  /** Next selectable row in `dir`, skipping the file headers. */
  const step = (dir: 1 | -1) => {
    for (let i = sel + dir; i >= 0 && i < rows.length; i += dir) {
      if (isTarget(rows[i])) {
        setSelected(i);
        return;
      }
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'Enter' && rows[sel]) {
      e.preventDefault();
      activate(rows[sel]);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[150] bg-[var(--color-bg-overlay,rgba(0,0,0,0.5))] flex items-start justify-center pt-[15vh]"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div
        className="w-[640px] max-w-[90vw] max-h-[64vh] flex flex-col overflow-hidden bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-lg)] shadow-2xl"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--color-border)]">
          <Search size={14} className="shrink-0 text-[var(--color-text-muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            placeholder="Find a file by name, or search inside files…"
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

        <div ref={listRef} className="flex-1 overflow-y-auto">
          {/* Said even when the action row is present: otherwise a query that
              matches no filename shows only "Search contents", which reads as
              a menu rather than as an answer to what was asked. */}
          {names.length === 0 && (
            <p className="px-4 py-4 text-center text-[11px] italic text-[var(--color-text-muted)]">
              {entries.length === 0
                ? 'Nothing to search — this workspace has no files the tree can show.'
                : 'No file matches that name.'}
            </p>
          )}
          {rows.map((row, i) => {
              if (row.kind === 'head') {
                return (
                  <div
                    key={row.key}
                    title={row.path}
                    className="flex items-center gap-2 px-4 pt-2.5 pb-1 text-[10px] uppercase tracking-wider text-[var(--color-text-muted)]"
                  >
                    <FileText size={11} className="shrink-0" />
                    <span className="truncate normal-case tracking-normal text-[11px] text-[var(--color-text-secondary)]">
                      {row.title}
                    </span>
                    <span className="ml-auto shrink-0">
                      {row.count}
                      {row.more ? '+' : ''}
                    </span>
                  </div>
                );
              }

              const active = i === sel;
              const base = `w-full flex items-center gap-2.5 px-4 text-left cursor-pointer transition-colors
                ${active ? 'bg-[var(--color-accent-muted)]' : 'hover:bg-[var(--color-bg-hover)]'}`;

              if (row.kind === 'action') {
                return (
                  <button key={row.key} data-row={i} onClick={() => activate(row)} className={`${base} py-2 border-t border-[var(--color-border)]`}>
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

              return (
                <button
                  key={row.key}
                  data-row={i}
                  onClick={() => activate(row)}
                  title={row.path}
                  className={`${base} py-1.5`}
                >
                  <FileText size={13} className="shrink-0 text-[var(--color-text-muted)]" />
                  <span className="text-[12px] text-[var(--color-text-primary)] truncate">{row.name}</span>
                  {row.dir && (
                    <span className="ml-auto min-w-0 shrink pl-3 text-[10px] text-[var(--color-text-muted)] truncate">
                      {row.dir}
                    </span>
                  )}
                </button>
              );
          })}
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-2 text-[10px] text-[var(--color-text-muted)] bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
          <span className="flex items-center gap-3 shrink-0">
            <span>↑↓ Navigate</span>
            <span>↵ {rows[sel]?.kind === 'action' ? 'Search' : 'Open'}</span>
            <span>Esc Close</span>
          </span>
          <span className="truncate text-right">
            {error ? (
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
            ) : (
              <>{entries.length} {entries.length === 1 ? 'file' : 'files'}</>
            )}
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
