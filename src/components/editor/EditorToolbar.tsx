import {
  Code, BookOpen, Columns2, Eye, GitBranch, Link, Map, X,
  Save, FileDown, ListTree, Type, Check, RotateCcw, ChevronDown,
} from 'lucide-react';
import { useState, useRef, useEffect, Fragment } from 'react';
import { useEditorStore, editorLanguageForPath, modeDisabledFor } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { appParts, saveActiveDocument, useHistoryAvailable } from '../../lib/app-parts';
import { minimapClearancePx, MINIMAP_MODES } from './minimap';
import { FONT_OPTIONS } from '../../lib/fonts';
import { persistConfigPatch } from '../../lib/config';
import type { EditorMode } from '../../lib/types';

// Editor slot offers mono + theme-default fonts (proportional/serif are awkward for
// code/markdown source). Mirrors SettingsPanel's editor-font filter.
const EDITOR_FONTS = FONT_OPTIONS.filter((o) => o.kind === 'mono' || o.kind === 'default');

// Toolbar font picker — writes the same `editor_font` config Settings does, so the
// choice is shared and persists. setEditorFont applies the `--font-editor` CSS var
// live; the get_config→save_config merge preserves every other config field.
function FontMenu() {
  const editorFont = useAppStore((s) => s.editorFont);
  const setEditorFont = useAppStore((s) => s.setEditorFont);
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

  const pick = async (value: string | null) => {
    setEditorFont(value);
    setOpen(false);
    // Serialized helper — an inline load/save here can race other config
    // writers (e.g. a recording-mode choice) and resurrect stale keys.
    await persistConfigPatch({ editor_font: value });
  };

  return (
    <div ref={ref} className="relative">
      <button
        title="Editor font"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
          ${open
            ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
            : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
          }`}
      >
        <Type size={12} />
      </button>
      {open && (
        <div data-popup className="absolute top-full right-0 mt-1 z-20 min-w-[210px] max-h-[280px] overflow-y-auto bg-[var(--color-bg-secondary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-lg py-1">
          {EDITOR_FONTS.map((o, i) => {
            const active = (editorFont ?? null) === o.value;
            return (
              <Fragment key={o.label}>
                <button
                  onClick={() => pick(o.value)}
                  className={`flex items-center w-full text-left px-2.5 py-1 text-[11px] gap-2 hover:bg-[var(--color-bg-hover)] cursor-pointer
                    ${active ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-secondary)]'}`}
                  style={o.value ? { fontFamily: o.value } : undefined}
                >
                  <Check size={11} className={active ? 'opacity-100' : 'opacity-0'} />
                  <span className="truncate">{o.label}</span>
                </button>
                {/* Divider after the "— Theme default —" entry (always index 0). */}
                {i === 0 && <div className="my-1 border-t border-[var(--color-border)]" />}
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Floating toolbar inside EditorPane.
// Adapts to two modes: normal editing (mode buttons + side-panel toggles
// + save cluster + Save As) and diff view (commit labels + close).
// The Save button opens the SavePanel (visible-impact save flow) — save
// execution, progress, and errors live in the panel, not here.
// editorMode + side-panel toggles + diff state read directly from the
// editor store; the toolbar is a thin presentational layer above them.

export interface EditorToolbarProps {
  isReadOnly: boolean;
  dirty: boolean;
  onSaveAs: () => void;
}

// Each names the mode the click will LAND on, not the current one — the
// button is a cycle, so what matters is where it takes you.
const MINIMAP_TITLES: Record<string, string> = {
  off: 'Minimap: off — show silhouette',
  silhouette: 'Minimap: silhouette — switch to detail (wider)',
  detail: 'Minimap: detail — switch to glyphs (widest)',
  glyph: 'Minimap: glyphs — hide',
};

// Mode controls: Live keeps its own slot (the flagship mode); Edit is the
// face of a split-button whose chevron dropdown carries the two markdown-only
// render modes. Full selection state stays visible — the face highlights for
// edit, the chevron takes the active tint when a dropdown mode is current.
const DROPDOWN_MODES: { mode: EditorMode; icon: typeof Code; label: string }[] = [
  { mode: 'split', icon: Columns2, label: 'Split' },
  { mode: 'preview', icon: Eye, label: 'Preview' },
];

export function EditorToolbar({
  isReadOnly,
  dirty,
  onSaveAs,
}: EditorToolbarProps) {
  const editorMode = useEditorStore((s) => s.editorMode);
  const setEditorMode = useEditorStore((s) => s.setEditorMode);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);
  // Non-markdown docs get reduced mode sets — YAML is Live/Edit only (Split
  // and Preview pipe through the markdown renderer, which reflows YAML as
  // paragraphs); code files are Edit only (no markdown render semantics at
  // all). The store's modeOverrideFor steers the mode at tab activation;
  // disabling the buttons here closes the remaining path and keeps the
  // highlighted mode honest.
  const docLanguage = editorLanguageForPath(activeTabPath ?? '');
  const outlineOpen = useEditorStore((s) => s.outlineOpen);
  const setOutlineOpen = useEditorStore((s) => s.setOutlineOpen);
  const wikilinksOpen = useEditorStore((s) => s.wikilinksOpen);
  const setWikilinksOpen = useEditorStore((s) => s.setWikilinksOpen);
  const historyOpen = useEditorStore((s) => s.historyOpen);
  const setHistoryOpen = useEditorStore((s) => s.setHistoryOpen);
  const compareState = useEditorStore((s) => s.compareState);
  const clearCompare = useEditorStore((s) => s.clearCompare);
  // Non-null once the transfer bar has applied a hunk this compare session —
  // gates the "Restore pre-transfer content" affordance.
  const preTransferSnapshot = useEditorStore((s) =>
    compareState ? s.preTransferSnapshots[compareState.path] : undefined
  );
  const restorePreTransfer = useEditorStore((s) => s.restorePreTransfer);
  const minimapMode = useAppStore((s) => s.minimapMode);
  const setMinimapMode = useAppStore((s) => s.setMinimapMode);
  const webPictures = useAppStore((s) => s.webPictures);
  const setWebPictures = useAppStore((s) => s.setWebPictures);
  const minimap = MINIMAP_MODES[minimapMode] ?? 'off';
  const isDiffMode = compareState !== null;
  // Save, or put away a save panel that is already open.
  const toggleSave = () => {
    const s = useEditorStore.getState();
    if (s.savePanelOpen) s.setSavePanelOpen(false);
    else saveActiveDocument();
  };
  // The history toggle shows only when the document has a history; the links
  // toggle only when the app has a side panel to open.
  const gitAvailable = useHistoryAvailable();
  const hasSidePanel = !!appParts().SidePanel;

  // Consolidated view picker (Split/Preview behind the chevron). Same
  // outside-click/Escape close pattern as FontMenu above.
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!modeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setModeMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [modeMenuOpen]);

  // Clear the minimap column: in the modes where a full-width editor puts a
  // minimap at the pane's right edge (edit, live, and the diff view's right
  // pane), the floating toolbar shifts left of it instead of overlaying.
  // Preview/split keep the right-2 position — no minimap under the toolbar
  // there. The offset derives from the minimap's own exported clearance so
  // the two can't drift apart.
  const clearMinimap = minimap !== 'off' && (isDiffMode || editorMode === 'edit' || editorMode === 'live');

  // Shared between both toolbar branches: the minimap renders in the diff
  // panes too, so the control that governs it has to be reachable there —
  // otherwise the diff toolbar shifts left for a column it cannot toggle.
  // Cycles fidelity rather than toggling: off -> silhouette -> detail -> off.
  // One control for both visibility and detail, matching the gutter cycle
  // (Ctrl+L) already established in the editor.
  const minimapButton = (
    <button
      title={MINIMAP_TITLES[minimap]}
      onClick={() => setMinimapMode((minimapMode + 1) % MINIMAP_MODES.length)}
      className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
        ${minimap === 'off'
          ? 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
          : 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
        }`}
    >
      <Map size={12} />
      {/* Detail mode is the only one that costs extra width, so it is the only
          one that needs to announce itself in the toolbar. */}
      {minimap === 'detail' && <span className="ml-0.5 text-[8px] leading-none">HD</span>}
      {minimap === 'glyph' && <span className="ml-0.5 text-[8px] leading-none">Aa</span>}
    </button>
  );

  return (
    <div
      className="absolute top-2 z-10 flex items-center gap-0.5 bg-[var(--color-bg-secondary)]/90 backdrop-blur-sm border border-[var(--color-border)] rounded-[var(--radius-md)] p-0.5"
      style={{ right: clearMinimap ? minimapClearancePx(minimap) : 8 }}
    >
      {isDiffMode ? (
        <>
          <span className="px-1.5 py-0.5 text-[9px] text-[var(--color-text-secondary)] truncate max-w-[300px]">
            <span className="text-[var(--color-success)]">{compareState.toLabel}</span>
            <span className="text-[var(--color-text-muted)] mx-1">vs</span>
            <span className="text-[var(--color-error)]">{compareState.fromLabel}</span>
          </span>
          <div className="w-px h-3 bg-[var(--color-border)]" />
          <button
            title="File History"
            onClick={() => setHistoryOpen(!historyOpen)}
            className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
              ${historyOpen
                ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
              }`}
          >
            <GitBranch size={12} />
          </button>
          {minimapButton}
          {preTransferSnapshot && (
            <>
              <div className="w-px h-3 bg-[var(--color-border)]" />
              <button
                title="Restore pre-transfer content"
                onClick={() => compareState && restorePreTransfer(compareState.path)}
                className="flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] text-[var(--color-warning)] hover:bg-[var(--color-bg-hover)] transition-colors cursor-pointer"
              >
                <RotateCcw size={12} />
              </button>
            </>
          )}
          <div className="w-px h-3 bg-[var(--color-border)]" />
          {/* Save-in-diff: the left compare pane is editable, so the save
              entry point must exist here too. Same handler as the normal
              branch — opens the SavePanel. */}
          <button
            title={dirty ? 'Save (Ctrl+S)' : 'No unsaved changes'}
            onClick={toggleSave}
            disabled={isReadOnly || !dirty}
            className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer disabled:cursor-default
              ${dirty && !isReadOnly
                ? 'text-[var(--color-warning)] hover:bg-[var(--color-bg-hover)]'
                : 'text-[var(--color-text-muted)] opacity-40'
              }`}
          >
            <Save size={12} />
          </button>
          <div className="w-px h-3 bg-[var(--color-border)]" />
          <button
            title="Close diff"
            onClick={clearCompare}
            className="flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-error)] transition-colors cursor-pointer"
          >
            <X size={12} />
          </button>
        </>
      ) : (
        <>
          {/* Live view — its own slot, left of the consolidated picker. */}
          <button
            title={modeDisabledFor(docLanguage, 'live') ? 'Live preview — markdown only' : 'Live preview'}
            disabled={modeDisabledFor(docLanguage, 'live')}
            onClick={() => setEditorMode('live')}
            className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors
              ${modeDisabledFor(docLanguage, 'live')
                ? 'text-[var(--color-text-muted)] opacity-40 cursor-not-allowed'
                : editorMode === 'live'
                  ? 'bg-[var(--color-bg-active)] text-[var(--color-text-primary)] cursor-pointer'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] cursor-pointer'
              }`}
          >
            <BookOpen size={12} />
          </button>
          {/* Consolidated picker: Edit is the clickable face; Split/Preview
              live on the chevron dropdown. The chevron carries the active
              tint while a dropdown mode is current, so state never hides. */}
          <div ref={modeMenuRef} className="relative flex items-center">
            <button
              title="Edit"
              onClick={() => setEditorMode('edit')}
              className={`flex items-center pl-1.5 pr-0.5 py-1 rounded-l-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
                ${editorMode === 'edit'
                  ? 'bg-[var(--color-bg-active)] text-[var(--color-text-primary)]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
                }`}
            >
              <Code size={12} />
            </button>
            <button
              title={
                editorMode === 'split' ? 'View: Split'
                : editorMode === 'preview' ? 'View: Preview'
                : 'More views'
              }
              onClick={() => setModeMenuOpen((o) => !o)}
              className={`flex items-center pr-1 pl-0.5 py-1 rounded-r-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
                ${modeMenuOpen || editorMode === 'split' || editorMode === 'preview'
                  ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
                }`}
            >
              <ChevronDown size={10} />
            </button>
            {modeMenuOpen && (
              <div data-popup className="absolute top-full right-0 mt-1 z-20 w-max min-w-[130px] bg-[var(--color-bg-secondary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-lg py-1">
                {DROPDOWN_MODES.map(({ mode, icon: Icon, label }) => {
                  const disabled = modeDisabledFor(docLanguage, mode);
                  const active = editorMode === mode;
                  return (
                    <button
                      key={mode}
                      title={disabled ? `${label} — markdown only` : label}
                      disabled={disabled}
                      onClick={() => {
                        setEditorMode(mode);
                        setModeMenuOpen(false);
                      }}
                      className={`flex items-center w-full text-left px-2.5 py-1 text-[11px] gap-2
                        ${disabled
                          ? 'text-[var(--color-text-muted)] opacity-40 cursor-not-allowed'
                          : active
                            ? 'text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)] cursor-pointer'
                            : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] cursor-pointer'
                        }`}
                    >
                      <Icon size={11} />
                      <span>{label}</span>
                    </button>
                  );
                })}
                <div className="my-1 border-t border-[var(--color-border)]" />
                <button
                  role="menuitemcheckbox"
                  aria-checked={webPictures}
                  title="Off: a web picture waits for a click, so its site is not told you opened the document. Diagrams leave theirs out."
                  onClick={() => { setWebPictures(!webPictures); setModeMenuOpen(false); }}
                  className="flex items-center w-full text-left px-2.5 py-1 text-[11px] gap-2 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] cursor-pointer"
                >
                  <Check size={11} className={webPictures ? 'text-[var(--color-accent)]' : 'opacity-0'} />
                  <span>Load pictures from the web</span>
                </button>
              </div>
            )}
          </div>
          <div className="w-px h-3 bg-[var(--color-border)]" />
          <FontMenu />
          {minimapButton}
          <button
            title="Outline"
            onClick={() => setOutlineOpen(!outlineOpen)}
            className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
              ${outlineOpen
                ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
              }`}
          >
            <ListTree size={12} />
          </button>
          {hasSidePanel && (
          <button
            title="Wikilinks"
            onClick={() => setWikilinksOpen(!wikilinksOpen)}
            className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
              ${wikilinksOpen
                ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
              }`}
          >
            <Link size={12} />
          </button>
          )}
          {hasSidePanel && gitAvailable && (
            <button
              title="File History"
              onClick={() => setHistoryOpen(!historyOpen)}
              className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
                ${historyOpen
                  ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
                }`}
            >
              <GitBranch size={12} />
            </button>
          )}
          <div className="w-px h-3 bg-[var(--color-border)]" />
          {/* Save — opens the SavePanel (visible-impact save flow). */}
          <button
            title={
              isReadOnly ? 'Read-only — saving disabled'
              : dirty ? 'Save (Ctrl+S)'
              : 'No unsaved changes'
            }
            onClick={toggleSave}
            disabled={isReadOnly || !dirty}
            className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer disabled:cursor-default
              ${dirty && !isReadOnly
                ? 'text-[var(--color-warning)] hover:bg-[var(--color-bg-hover)]'
                : 'text-[var(--color-text-muted)] opacity-40'
              }`}
          >
            <Save size={12} />
          </button>
          <button
            title="Save As… (Ctrl+Shift+S)"
            onClick={onSaveAs}
            className="flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] transition-colors cursor-pointer"
          >
            <FileDown size={12} />
          </button>
        </>
      )}
    </div>
  );
}
