import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, PanelLeftClose, PanelLeftOpen, Save as SaveIcon, Search, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { editorLanguageForPath, useEditorStore } from '../../stores/editorStore';
import { codeLanguageDescriptionForPath } from '../editor/MarkdownEditor';
import { zoomStep, zoomReset } from '../../lib/zoom';
import { togglePalette, openPaletteWith } from '../../lib/palette';
import { compactCount as compact, estimateTokens } from '../../lib/tokens';

/** Human label for the status bar: language-data name for code files
 *  (e.g. "Rust", "Python"), the editor language otherwise. */
function languageLabel(path: string): string {
  const language = editorLanguageForPath(path);
  if (language !== 'code') return language;
  return codeLanguageDescriptionForPath(path)?.name ?? 'code';
}
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { GitBadge } from '../git/GitBadge';
import { persistConfigPatch } from '../../lib/config';
import { THEMES } from '../../lib/themes';
import type { ThemeName } from '../../lib/types';


// Keyboard-shortcuts reference — status-bar far right, opens upward.
// Lists only shortcuts that actually exist; extend alongside new bindings.
const SHORTCUT_GROUPS: { title: string; rows: { keys: string[]; label: string }[] }[] = [
  {
    title: 'Saving',
    rows: [
      { keys: ['Ctrl', 'S'], label: 'Save — opens the save panel' },
      { keys: ['Ctrl', 'S'], label: 'Save again while open — saves instantly' },
      { keys: ['Enter'], label: 'Confirm save (in the panel)' },
      { keys: ['Ctrl', 'Shift', 'S'], label: 'Save As…' },
    ],
  },
  {
    title: 'Editing',
    rows: [
      { keys: ['Ctrl', 'Z'], label: 'Undo' },
      { keys: ['Ctrl', 'Y'], label: 'Redo' },
      { keys: ['[', '['], label: 'Link to another note (autocomplete)' },
    ],
  },
  {
    title: 'View',
    rows: [
      { keys: ['Ctrl', 'L'], label: 'Cycle gutter columns — numbers, warnings, headers' },
      { keys: ['Ctrl', '+'], label: 'Zoom in — the editor or the preview, whichever you are on' },
      { keys: ['Ctrl', '−'], label: 'Zoom out' },
      { keys: ['Ctrl', '0'], label: 'Reset zoom to 100%' },
      { keys: ['Ctrl', 'wheel'], label: 'Zoom the pane under the pointer (a diagram zooms itself)' },
    ],
  },
  {
    title: 'Search',
    rows: [
      { keys: ['Ctrl', 'K'], label: 'Find a file by name, or search inside every file' },
      { keys: ['Ctrl', '1-9'], label: 'Switch to another workspace (before you type)' },
      { keys: ['Ctrl', 'C'], label: 'Copy the highlighted result — its name, or the matching line' },
      { keys: ['Alt', 'C'], label: 'Copy the highlighted result’s full path' },
      { keys: ['Alt', 'Shift', 'C'], label: 'Copy the highlighted file’s whole contents' },
      { keys: ['Ctrl', 'F'], label: 'Find in document (opens the editor from preview)' },
      { keys: ['Enter'], label: 'Next match (in the search field)' },
      { keys: ['Shift', 'Enter'], label: 'Previous match' },
      { keys: ['F3'], label: 'Next match' },
      { keys: ['Esc'], label: 'Close search' },
    ],
  },
  {
    title: 'Everywhere',
    rows: [
      { keys: ['Esc'], label: 'Close panel, dialog, or menu' },
    ],
  },
];

function KeyboardShortcuts() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const kbd = (k: string, i: number) => (
    <kbd
      key={i}
      className="px-1 py-[1px] text-[9px] font-mono rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] text-[var(--color-text-secondary)]"
    >
      {k}
    </kbd>
  );

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Keyboard shortcuts"
        className={`p-0.5 rounded-[var(--radius-sm)] cursor-pointer transition-colors
          ${open
            ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
            : 'hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]'
          }`}
      >
        <Keyboard size={12} />
      </button>
      {open && (
        <div data-popup className="absolute bottom-full right-0 mb-1.5 z-30 w-[280px] p-3 flex flex-col gap-2.5 bg-[var(--color-bg-secondary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-xl">
          {SHORTCUT_GROUPS.map((g) => (
            <div key={g.title} className="flex flex-col gap-1">
              <span className="text-[9px] uppercase tracking-wider text-[var(--color-text-muted)] font-medium">
                {g.title}
              </span>
              {g.rows.map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="flex items-center gap-0.5 shrink-0 w-[84px]">
                    {r.keys.map(kbd)}
                  </span>
                  <span className="text-[10px] text-[var(--color-text-secondary)]">{r.label}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function StatusBar() {
  const tabs = useEditorStore((s) => s.tabs);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const theme = useAppStore((s) => s.theme);
  const editorScale = useAppStore((s) => s.editorScale);
  const previewScale = useAppStore((s) => s.previewScale);
  const setTheme = useAppStore((s) => s.setTheme);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const setSavePanelOpen = useEditorStore((s) => s.setSavePanelOpen);
  const cursor = useEditorStore((s) => s.cursor);
  const searchMatches = useEditorStore((s) => s.searchMatches);
  const editorMode = useEditorStore((s) => s.editorMode);
  const liveFind = useEditorStore((s) => s.liveFind);
  const lastSearch = useAppStore((s) => s.lastSearch);
  // A query of nothing but spaces is a legitimate search but not a legible
  // label, so the chip keys on what would actually render.
  const lastSearchLabel = lastSearch?.trim() || null;

  const active = tabs.find((t) => t.path === activeTabPath) ?? null;
  // Newline count without allocating a per-line array (runs per keystroke).
  const lineCount = useMemo(() => {
    if (!active) return 0;
    let n = 1;
    for (let i = active.content.indexOf('\n'); i !== -1; i = active.content.indexOf('\n', i + 1)) n++;
    return n;
  }, [active?.content]);
  // Characters and words in one pass over the doc (same per-keystroke cost
  // posture as lineCount above, gated by useMemo). The estimate itself lives
  // in lib/tokens, shared with the Ctrl+K results column — two copies of this
  // formula would describe the same file with different numbers.
  const { charCount, tokenEstimate } = useMemo(() => {
    if (!active) return { charCount: 0, tokenEstimate: 0 };
    const text = active.content;
    let words = 0;
    let inWord = false;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      const space = c === 32 || c === 10 || c === 9 || c === 13;
      if (space) inWord = false;
      else if (!inWord) { words++; inWord = true; }
    }
    return { charCount: text.length, tokenEstimate: estimateTokens(text.length, words) };
  }, [active?.content]);
  const label = useMemo(
    () => (active && !active.viewerKind ? languageLabel(active.path) : null),
    [active?.path, active?.viewerKind],
  );

  return (
    <div className="h-6 shrink-0 flex items-center gap-3 px-2 text-[10px] text-[var(--color-text-secondary)] bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
      {workspace && (
        <button
          onClick={toggleSidebar}
          title={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          className="h-full -ml-1 pr-1 flex items-start shrink-0 group cursor-pointer"
        >
          {/* Mirror of the titlebar's repo-bar tab, flipped: the sidebar sits
              ABOVE the status bar, so this docks to the bar's TOP edge —
              rounded bottom corners, no top border, nudged up a pixel to cover
              the status-bar rule and merge into the panel above. Collapsed, it
              undocks into a free-floating outlined chip. */}
          <span
            className={`flex items-center justify-center w-[24px] h-[18px] border border-[var(--color-border)] transition-colors group-hover:bg-[var(--color-bg-hover)]
              ${sidebarCollapsed
                ? 'mt-[3px] rounded-[var(--radius-sm)] bg-transparent text-[var(--color-text-secondary)] group-hover:text-[var(--color-text-primary)]'
                // Accent border, matching the sidebar's own accent outline.
                : 'relative z-10 -mt-px rounded-b-[var(--radius-sm)] border-t-0 border-[var(--color-accent)] bg-[var(--color-accent-muted)] text-[var(--color-accent)]'
              }`}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={12} /> : <PanelLeftClose size={12} />}
          </span>
        </button>
      )}
      {active ? (
        <>
          <span className="truncate" title={active.path}>
            {active.title}
            {active.dirty && <span className="text-[var(--color-warning)]"> •</span>}
          </span>
          {active.viewerKind ? (
            <span className="shrink-0 uppercase">{active.viewerKind}</span>
          ) : (
            <>
              <span className="shrink-0">{label}</span>
              {/* Preview renders no editor, so any caret still in the store
                  belongs to whatever was last edited — not to this view. */}
              {cursor && editorMode !== 'preview' && (
                <span className="shrink-0 tabular-nums" title="Caret position — line and column">
                  {'Ln ' + cursor.line + ', Col ' + cursor.col}
                  {cursor.selected > 0 && ' (' + cursor.selected.toLocaleString() + ' selected)'}
                </span>
              )}
              <span className="shrink-0">{lineCount.toLocaleString()} lines</span>
              <span className="shrink-0">{charCount.toLocaleString()} chars</span>
              <span className="shrink-0" title="Estimated — Marvelous ships no tokenizer, so this approximates rather than counts">
                ~{compact(tokenEstimate)} tokens
              </span>
              {/* Only while a search is actually running. Wears the same
                  warning tone as the minimap's ticks, so the number and the
                  marks it counts read as one thing. */}
              {searchMatches && (
                <span
                  className="shrink-0 text-[var(--color-warning)]"
                  title="Matches for the current search, in this document"
                >
                  {compact(searchMatches.count)}{searchMatches.capped ? '+' : ''}{' '}
                  {searchMatches.count === 1 && !searchMatches.capped ? 'match' : 'matches'}
                </span>
              )}
              {/* Preview has no search panel to say what is highlighted, or to
                  end it with. */}
              {searchMatches && liveFind && editorMode === 'preview' && (
                <button
                  onClick={() => useEditorStore.getState().setLiveFind(null)}
                  title={`Stop highlighting “${liveFind.search}” (Esc)`}
                  className="flex items-center gap-1 min-w-0 max-w-[200px] -ml-2 text-[var(--color-warning)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  <span className="truncate">for “{liveFind.search}”</span>
                  <X size={10} className="shrink-0" />
                </button>
              )}
            </>
          )}
        </>
      ) : (
        <span className="truncate">{workspace ? workspace.name : 'No file open'}</span>
      )}
      <div className="flex-1" />
      {/* The same argument the zoom readout makes below: a shortcut nobody can
          see is a shortcut nobody finds. This one carries a second weight —
          it is the whole feature's only other door, so the palette stays
          reachable on a machine or layout where the key does not land. */}
      {workspace && (
        <button
          onClick={() => (lastSearchLabel ? openPaletteWith(lastSearch!) : togglePalette())}
          title={
            lastSearchLabel
              ? `Search again for “${lastSearch}” — or Ctrl+K to start fresh`
              : 'Find a file by name, or search inside every file — Ctrl+K'
          }
          className="h-full px-1.5 flex items-center gap-1 shrink-0 min-w-0 cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
        >
          <Search size={11} className="shrink-0" />
          {/* One slot, two tenants. The key by DEFAULT — "Search" named a
              thing you already knew you wanted, while the shortcut is the part
              you cannot guess, and this is the only place it shows without
              opening a popover. Once there is a last search the term takes the
              slot instead: it is the more specific thing to say, and the key
              stays in the tooltip.

              Bounded in CSS rather than by trimming the string. A character
              cap is a guess about glyph widths; max-w plus truncate is a
              promise — and this row has no overflow guard of its own, so an
              unbounded label would eat the file info to its left and then
              push the theme picker off the edge. */}
          {lastSearchLabel ? (
            <span className="max-w-[120px] truncate italic text-[var(--color-text-muted)]">
              {lastSearchLabel}
            </span>
          ) : (
            <kbd className="shrink-0 px-1 py-[1px] text-[9px] font-mono rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] text-[var(--color-text-secondary)]">
              ⌃K
            </kbd>
          )}
        </button>
      )}
      <GitBadge />
      {active && !active.viewerKind && active.dirty && (
        <button
          onClick={() => setSavePanelOpen(true)}
          title="Save this file — Ctrl+S"
          className="h-full px-1.5 flex items-center gap-1 shrink-0 cursor-pointer transition-colors text-[var(--color-warning)] hover:bg-[var(--color-bg-hover)]"
        >
          <SaveIcon size={11} />
          Save
        </button>
      )}
      {/* Zoom. Present whenever a document is, NOT only when it is off 100%:
          Ctrl+wheel and Ctrl+= / − / 0 are undiscoverable on their own, so a
          readout that appeared only once you had already zoomed left nothing to
          find the feature WITH. The Save button can hide while clean because
          Ctrl+S and the toolbar still announce saving; zoom had no other
          surface at all.

          It acts on whichever pane the current mode is showing — preview mode
          on the preview, every other mode on the editor, since in split the
          editor is the surface being worked in. Steps and clamping come from
          lib/zoom so the button and the gesture cannot disagree, and so the
          editor's follow-up requestMeasure is not forgotten here. */}
      {active && !active.viewerKind && (() => {
        const region = editorMode === 'preview' ? 'preview' : 'editor';
        const scale = region === 'preview' ? previewScale : editorScale;
        const btn = 'h-full px-1 flex items-center shrink-0 cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]';
        return (
          <div
            className="h-full flex items-center shrink-0"
            title={`${region === 'preview' ? 'Preview' : 'Editor'} zoom — Ctrl+wheel, or Ctrl+= / Ctrl+− / Ctrl+0`}
          >
            <button className={btn} onClick={() => zoomStep(region, -1)} aria-label="Zoom out">−</button>
            <button
              className={`${btn} tabular-nums`}
              onClick={() => zoomReset(region)}
              aria-label="Reset zoom to 100%"
            >
              {Math.round(scale * 100)}%
            </button>
            <button className={btn} onClick={() => zoomStep(region, 1)} aria-label="Zoom in">+</button>
          </div>
        );
      })()}
      <select
        value={theme}
        onChange={(e) => {
          const t = e.target.value as ThemeName;
          setTheme(t);
          void persistConfigPatch({ theme: t });
        }}
        title="Theme"
        className="shrink-0 text-[10px] bg-transparent text-[var(--color-text-secondary)] border-none outline-none cursor-pointer hover:text-[var(--color-text-primary)]"
      >
        {THEMES.map((t) => (
          <option key={t} value={t} className="bg-[var(--color-bg-primary)] text-[var(--color-text-primary)]">
            {t}
          </option>
        ))}
      </select>
      <KeyboardShortcuts />
    </div>
  );
}
