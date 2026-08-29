import {
  Code, BookOpen, Columns2, Eye, GitBranch, Link, Map, X,
  Save, FileDown, ListTree, Type, Check, RotateCcw,
} from 'lucide-react';
import { useState, useRef, useEffect, Fragment } from 'react';
import { useEditorStore, editorLanguageForPath, modeDisabledFor } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { MINIMAP_CLEARANCE_PX } from './minimap';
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
        <div className="absolute top-full right-0 mt-1 z-20 min-w-[210px] max-h-[280px] overflow-y-auto bg-[var(--color-bg-secondary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-lg py-1">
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

// Live leads (the flagship mode), separated from the utility modes.
// `divider` renders a separator BEFORE that entry.
const modes: { mode: EditorMode; icon: typeof Code; label: string; divider?: boolean }[] = [
  { mode: 'live', icon: BookOpen, label: 'Live preview' },
  { mode: 'edit', icon: Code, label: 'Edit', divider: true },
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
  const minimapEnabled = useAppStore((s) => s.minimapEnabled);
  const toggleMinimap = useAppStore((s) => s.toggleMinimap);
  const isDiffMode = compareState !== null;
  // Git surfaces (history toggle) exist only when the workspace is a repo.
  const gitAvailable = useWorkspaceStore((s) => s.workspace?.git != null);

  // Clear the minimap column: in the modes where a full-width editor puts a
  // minimap at the pane's right edge (edit, live, and the diff view's right
  // pane), the floating toolbar shifts left of it instead of overlaying.
  // Preview/split keep the right-2 position — no minimap under the toolbar
  // there. The offset derives from the minimap's own exported clearance so
  // the two can't drift apart.
  const clearMinimap = minimapEnabled && (isDiffMode || editorMode === 'edit' || editorMode === 'live');

  return (
    <div
      className="absolute top-2 z-10 flex items-center gap-0.5 bg-[var(--color-bg-secondary)]/90 backdrop-blur-sm border border-[var(--color-border)] rounded-[var(--radius-md)] p-0.5"
      style={{ right: clearMinimap ? MINIMAP_CLEARANCE_PX : 8 }}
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
            onClick={() => useEditorStore.getState().setSavePanelOpen(!useEditorStore.getState().savePanelOpen)}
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
          {modes.map(({ mode, icon: Icon, label, divider }) => {
            const disabled = modeDisabledFor(docLanguage, mode);
            return (
              <Fragment key={mode}>
              {divider && <div className="w-px h-3 bg-[var(--color-border)]" />}
              <button
                title={disabled ? `${label} — markdown only` : label}
                disabled={disabled}
                onClick={() => setEditorMode(mode)}
                className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors
                  ${disabled
                    ? 'text-[var(--color-text-muted)] opacity-40 cursor-not-allowed'
                    : editorMode === mode
                      ? 'bg-[var(--color-bg-active)] text-[var(--color-text-primary)] cursor-pointer'
                      : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] cursor-pointer'
                  }`}
              >
                <Icon size={12} />
              </button>
              </Fragment>
            );
          })}
          <div className="w-px h-3 bg-[var(--color-border)]" />
          <FontMenu />
          <button
            title="Minimap"
            onClick={toggleMinimap}
            className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer
              ${minimapEnabled
                ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
              }`}
          >
            <Map size={12} />
          </button>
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
          {gitAvailable && (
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
            onClick={() => useEditorStore.getState().setSavePanelOpen(!useEditorStore.getState().savePanelOpen)}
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
