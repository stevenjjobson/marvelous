import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ListTree, Search, X } from 'lucide-react';
import { EditorView } from '@codemirror/view';
import { useEditorStore } from '../../stores/editorStore';
import { getActiveEditorView } from './editorViewRef';
import { slugifyHeading } from './MarkdownPreview';
import { useFuzzySearch } from '../../hooks/useFuzzySearch';

interface OutlineHeading {
  level: number;
  text: string;
  line: number; // 0-based, full-document
}

interface LineItem {
  line: number; // 0-based, full-document
  text: string;
}

// Module-level for useFuzzySearch index-memoization stability.
const LINE_SEARCH_KEYS = ['text'];

// Collapsible left outline + in-document search. Headings come from the unified
// markdown_ast parser (dfd_headings) so they're fence-aware and agree with the
// TOC + diagnostics. Typing in the search box fuzzy-matches the active doc's
// body lines (scoped to just this doc) via the shared useFuzzySearch hook.
// Both headings and search hits jump the same way — editor (edit/split) by line,
// preview by nearest-heading anchor. Phase 14.3 Track 5b.
export function OutlineBar({ content }: { content: string }) {
  const [headings, setHeadings] = useState<OutlineHeading[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const editorMode = useEditorStore((s) => s.editorMode);
  const setOutlineOpen = useEditorStore((s) => s.setOutlineOpen);
  // ONLY this component selects editorTopLine (kept to integer-line granularity
  // by the tracker, so this re-renders on section crossings, not every pixel).
  const editorTopLine = useEditorStore((s) => s.editorTopLine);

  // Debounced heading fetch on live content change (tracks edits).
  useEffect(() => {
    let cancelled = false;
    const handle = window.setTimeout(() => {
      invoke<OutlineHeading[]>('markdown_headings', { content })
        .then((h) => { if (!cancelled) { setHeadings(h); setLoading(false); } })
        .catch(() => { if (!cancelled) { setHeadings([]); setLoading(false); } });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(handle); };
  }, [content]);

  // Searchable body lines (full-doc line numbers), excluding frontmatter, the
  // machine-written compressed tail some files carry, and blank lines.
  const lineItems = useMemo<LineItem[]>(() => {
    const all = content.split('\n');
    let fmEnd = -1;
    if (all[0]?.trim() === '---') {
      for (let i = 1; i < all.length; i++) {
        if (all[i].trim() === '---') { fmEnd = i; break; }
      }
    }
    let cutoff = all.length;
    for (let i = 0; i < all.length; i++) {
      if (all[i].includes('<!-- DFD:COMPRESSED -->')) { cutoff = i; break; }
    }
    const items: LineItem[] = [];
    for (let i = fmEnd + 1; i < cutoff; i++) {
      if (all[i].trim()) items.push({ line: i, text: all[i] });
    }
    return items;
  }, [content]);

  const searching = query.trim().length > 0;
  const results = useFuzzySearch(lineItems, query, { keys: LINE_SEARCH_KEYS }).slice(0, 60);

  // Active heading = last one at/above the editor's top visible line (edit/split).
  let activeIndex = -1;
  if (editorMode !== 'preview') {
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].line <= editorTopLine) activeIndex = i;
      else break;
    }
  }

  // Jump to a 0-based doc line: scroll whichever panes are mounted — editor
  // (edit/split) exactly, preview to the nearest heading at/above the line.
  const jumpToLine = (line: number) => {
    if (editorMode === 'edit' || editorMode === 'split') {
      const view = getActiveEditorView();
      if (view) {
        const lineNo = Math.min(line + 1, view.state.doc.lines);
        const pos = view.state.doc.line(lineNo).from;
        view.dispatch({
          selection: { anchor: pos },
          effects: EditorView.scrollIntoView(pos, { y: 'start' }),
        });
        view.focus();
      }
    }
    if (editorMode === 'preview' || editorMode === 'split') {
      let slug = '';
      for (const h of headings) {
        if (h.line <= line) slug = slugifyHeading(h.text);
        else break;
      }
      if (slug) {
        document
          .querySelector(`.prose-custom #${CSS.escape(slug)}`)
          ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    }
  };

  return (
    <div className="w-[240px] shrink-0 border-r border-[var(--color-border)] bg-[var(--color-bg-secondary)] flex flex-col h-full">
      <div className="flex items-center px-2 py-1 text-[8px] uppercase tracking-wider text-[var(--color-text-muted)] font-semibold border-b border-[var(--color-border)]">
        <ListTree size={9} className="mr-1" /> Outline
        {/* Same store flag the toolbar's Outline button toggles — closing from
            the pane's own title is the shorter path back out of it. */}
        <button
          onClick={() => setOutlineOpen(false)}
          title="Hide outline"
          className="ml-auto shrink-0 p-0.5 -mr-0.5 rounded-[var(--radius-sm)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
        >
          <X size={10} />
        </button>
      </div>
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-[var(--color-border)]">
        <Search size={10} className="shrink-0 text-[var(--color-text-muted)]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search this doc…"
          className="w-full bg-transparent outline-none text-[10px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]"
        />
        {query && (
          <button
            onClick={() => setQuery('')}
            title="Clear"
            className="shrink-0 text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] cursor-pointer"
          >
            <X size={10} />
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
        {searching ? (
          results.length === 0 ? (
            <p className="px-1 text-[9px] text-[var(--color-text-muted)] italic">No matches.</p>
          ) : (
            results.map((r) => (
              <button
                key={r.line}
                onClick={() => jumpToLine(r.line)}
                title={r.text.trim()}
                className="w-full text-left px-1.5 py-1 rounded cursor-pointer transition-colors text-[9px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] flex gap-1.5"
              >
                <span className="shrink-0 text-[8px] text-[var(--color-text-muted)] tabular-nums">{r.line + 1}</span>
                <span className="truncate">{r.text.trim().replace(/[`*_~]/g, '')}</span>
              </button>
            ))
          )
        ) : loading ? (
          <div className="px-1 text-[9px] text-[var(--color-text-muted)]">Loading…</div>
        ) : headings.length === 0 ? (
          <p className="px-1 text-[9px] text-[var(--color-text-muted)] italic">No headings.</p>
        ) : (
          headings.map((h, i) => (
            <button
              key={`${i}-${h.line}`}
              onClick={() => jumpToLine(h.line)}
              title={h.text}
              style={{ paddingLeft: `${(h.level - 1) * 10 + 6}px` }}
              className={`w-full text-left pr-1.5 py-1 rounded cursor-pointer transition-colors text-[9px] truncate ${
                i === activeIndex
                  ? 'bg-[var(--color-accent-muted)] text-[var(--color-accent)]'
                  : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
              }`}
            >
              {h.text.replace(/[`*_~]/g, '')}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
