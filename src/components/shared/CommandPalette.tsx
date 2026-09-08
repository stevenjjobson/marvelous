import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Search, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useFileOperations } from '../../hooks/useFileOperations';
import { useFuzzySearch } from '../../hooks/useFuzzySearch';
import { flattenTree } from '../../lib/file-index';

// Module-level for useFuzzySearch index-memoization stability. The filename
// outweighs its folder so a query matching both ranks the file itself first —
// otherwise "lib" puts every file under src/lib above lib.ts.
const NAME_KEYS = [
  { name: 'name', weight: 3 },
  { name: 'dir', weight: 1 },
];

// The list is a keyboard surface, not a browsing one: past ~50 rows you are
// better off typing another character than scrolling.
const MAX_RESULTS = 50;

/**
 * Ctrl+K — find a file anywhere in the workspace by name.
 *
 * Layered at z-150: above the context menu, below AppDialog and
 * LinkUpdateReview. This is navigation, not a decision, so anything that DOES
 * demand a decision covers it.
 */
export function CommandPalette() {
  const open = useAppStore((s) => s.paletteOpen);
  // Mounted only while open, so query and selection can never survive a close.
  return open ? <Palette /> : null;
}

function Palette() {
  const tree = useWorkspaceStore((s) => s.tree);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const { openFileInEditor } = useFileOperations();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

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
  const results = useFuzzySearch(entries, query, { keys: NAME_KEYS }).slice(0, MAX_RESULTS);

  // The refresh landing mid-type can shorten the list under a selection that
  // was valid a moment ago, so the index is clamped at the point of use rather
  // than trusted.
  const sel = results.length === 0 ? -1 : Math.min(selected, results.length - 1);

  useEffect(() => { setSelected(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-row="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const activate = (path: string) => {
    void openFileInEditor(path);
    close();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected(Math.min(sel + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected(Math.max(sel - 1, 0));
    } else if (e.key === 'Enter' && sel >= 0) {
      e.preventDefault();
      activate(results[sel].path);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[150] bg-[var(--color-bg-overlay,rgba(0,0,0,0.5))] flex items-start justify-center pt-[15vh]"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div
        className="w-[600px] max-w-[90vw] max-h-[60vh] flex flex-col overflow-hidden bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-lg)] shadow-2xl"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--color-border)]">
          <Search size={14} className="shrink-0 text-[var(--color-text-muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            placeholder="Find a file by name…"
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
          {results.length === 0 ? (
            <p className="px-4 py-6 text-center text-[11px] italic text-[var(--color-text-muted)]">
              {entries.length === 0
                ? 'Nothing to search — this workspace has no files the tree can show.'
                : 'No file matches that name.'}
            </p>
          ) : (
            results.map((r, i) => (
              <button
                key={r.path}
                data-row={i}
                onClick={() => activate(r.path)}
                title={r.path}
                className={`w-full flex items-center gap-2.5 px-4 py-1.5 text-left cursor-pointer transition-colors
                  ${i === sel ? 'bg-[var(--color-accent-muted)]' : 'hover:bg-[var(--color-bg-hover)]'}`}
              >
                <FileText size={13} className="shrink-0 text-[var(--color-text-muted)]" />
                <span className="text-[12px] text-[var(--color-text-primary)] truncate">{r.name}</span>
                {r.dir && (
                  <span className="ml-auto min-w-0 shrink pl-3 text-[10px] text-[var(--color-text-muted)] truncate">
                    {r.dir}
                  </span>
                )}
              </button>
            ))
          )}
        </div>

        <div className="flex items-center justify-between px-4 py-2 text-[10px] text-[var(--color-text-muted)] bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
          <span className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Open</span>
            <span>Esc Close</span>
          </span>
          <span>{entries.length} {entries.length === 1 ? 'file' : 'files'}</span>
        </div>
      </div>
    </div>
  );
}
