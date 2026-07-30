import {
  Code, BookOpen, Columns2, Eye, GitBranch, Link, Map, X,
  Save, Loader2, AlertCircle, FileDown, ListTree, Type, Check, StickyNote,
} from 'lucide-react';
import { useState, useRef, useEffect, Fragment } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useEditorStore, editorLanguageForPath, modeDisabledFor } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { FONT_OPTIONS } from '../../lib/fonts';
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
    try {
      const current = await invoke<Record<string, unknown>>('load_config');
      await invoke('save_config', { config: { ...current, editor_font: value } });
    } catch (err) {
      console.error('Failed to persist editor font:', err);
    }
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

// Save-with-note popover: the note becomes the save's history entry in
// place of the derived "Update <file>" (delta annotation; naming a whole
// version is the close guard's checkpoint field). Rendered only when the
// workspace is a git repo — without history a note has nowhere to live.
function SaveNoteButton({ disabled, onSaveWithNote }: {
  disabled: boolean;
  onSaveWithNote: (note: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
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

  const submit = () => {
    const trimmed = note.trim();
    if (!trimmed) return;
    setOpen(false);
    setNote('');
    onSaveWithNote(trimmed);
  };

  return (
    <div ref={ref} className="relative">
      <button
        title={disabled ? 'Save with a note — nothing unsaved' : 'Save with a note'}
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer disabled:cursor-default
          ${open
            ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
            : disabled
              ? 'text-[var(--color-text-muted)] opacity-40'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
          }`}
      >
        <StickyNote size={12} />
      </button>
      {open && (
        <div className="absolute top-full right-0 mt-1.5 z-20 w-[240px] p-1.5 flex items-center gap-1.5 bg-[var(--color-bg-secondary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-lg">
          <input
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder="What changed?"
            className="flex-1 min-w-0 px-1.5 py-1 text-[11px] rounded-[var(--radius-sm)] bg-[var(--color-bg-primary)] border border-[var(--color-border)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none focus:border-[var(--color-accent)]"
          />
          <button
            onClick={submit}
            disabled={!note.trim()}
            className="px-2 py-1 text-[11px] rounded-[var(--radius-sm)] bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] cursor-pointer disabled:opacity-40 disabled:cursor-default"
          >
            Save
          </button>
        </div>
      )}
    </div>
  );
}

// Floating toolbar inside EditorPane.
// Adapts to two modes: normal editing (mode buttons + side-panel toggles
// + save cluster + Save As) and diff view (commit labels + close).
// Visual state for the Save cluster is owned by the parent EditorPane —
// the parent runs the save flow and owns saving / saveError lifetimes.
// editorMode + side-panel toggles + diff state read directly from the
// editor store; the toolbar is a thin presentational layer above them.

export interface EditorToolbarProps {
  isReadOnly: boolean;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
  /** Save with a user note — the note becomes this save's history entry. */
  onSaveWithNote: (note: string) => void;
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
  saving,
  saveError,
  onSave,
  onSaveWithNote,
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
  const minimapEnabled = useAppStore((s) => s.minimapEnabled);
  const toggleMinimap = useAppStore((s) => s.toggleMinimap);
  const isDiffMode = compareState !== null;
  // Git surfaces (history toggle) exist only when the workspace is a repo.
  const gitAvailable = useWorkspaceStore((s) => s.workspace?.git != null);

  return (
    <div className="absolute top-2 right-2 z-10 flex items-center gap-0.5 bg-[var(--color-bg-secondary)]/90 backdrop-blur-sm border border-[var(--color-border)] rounded-[var(--radius-md)] p-0.5">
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
          {/* Save cluster — icon color encodes state. */}
          {saveError ? (
            <button
              title={`Save failed: ${saveError} — click to retry`}
              onClick={onSave}
              disabled={isReadOnly || saving}
              className="flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] text-[var(--color-error)] hover:bg-[var(--color-bg-hover)] cursor-pointer disabled:opacity-30"
            >
              <AlertCircle size={12} />
            </button>
          ) : saving ? (
            <span
              title="Saving…"
              className="flex items-center px-1.5 py-1 text-[10px] text-[var(--color-accent)]"
            >
              <Loader2 size={12} className="animate-spin" />
            </span>
          ) : (
            <button
              title={
                isReadOnly ? 'Read-only — saving disabled'
                : dirty ? 'Save (Ctrl+S)'
                : 'No unsaved changes'
              }
              onClick={onSave}
              disabled={isReadOnly || !dirty}
              className={`flex items-center px-1.5 py-1 rounded-[var(--radius-sm)] text-[10px] transition-colors cursor-pointer disabled:cursor-default
                ${dirty && !isReadOnly
                  ? 'text-[var(--color-warning)] hover:bg-[var(--color-bg-hover)]'
                  : 'text-[var(--color-text-muted)] opacity-40'
                }`}
            >
              <Save size={12} />
            </button>
          )}
          {gitAvailable && (
            <SaveNoteButton
              disabled={isReadOnly || !dirty || saving}
              onSaveWithNote={onSaveWithNote}
            />
          )}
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
