import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { FileWarning } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useEditorStore } from '../../stores/editorStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { saveFile } from '../../lib/save-file';

/** Confirm dialog shown when the window close was intercepted over dirty
 * tabs (see lib/close-guard.ts for the interception). Vocabulary rule:
 * the surface speaks "versions" — never commit/tag. A non-empty version
 * name becomes an annotated checkpoint tag layered above the ordinary
 * per-save history; the saves themselves are the same path as Ctrl+S.
 */
export function CloseGuard() {
  const open = useAppStore((s) => s.closeGuardOpen);
  return open ? <CloseGuardModal /> : null;
}

function CloseGuardModal() {
  const setOpen = useAppStore((s) => s.setCloseGuardOpen);
  const tabs = useEditorStore((s) => s.tabs);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const recordingModes = useWorkspaceStore((s) => s.recordingModes);
  const hasGit = workspace?.git != null;
  // Per-repo recording mode: 'record' versions the exit saves + offers the
  // checkpoint name; 'manual' (or not-yet-chosen — fail-safe: never write
  // history uninvited) saves plainly.
  const repoRoot = workspace?.git?.repo_root;
  const mode = repoRoot ? recordingModes[repoRoot] : undefined;
  const recording = hasGit && mode === 'record';
  const undecided = hasGit && mode === undefined;
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const dirtyTabs = tabs.filter((t) => t.dirty);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!busy) setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, setOpen]);

  const saveAndClose = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // Sequential, commits awaited: destroy() must not run over an
      // in-flight commit, and concurrent commits race each other on HEAD.
      for (const t of dirtyTabs) {
        await saveFile(t.path, t.content, { awaitCommit: true, commit: recording });
      }
    } catch (err) {
      // A failed save is blocking — the window stays open. Discard stays
      // available as the explicit way out.
      setBusy(false);
      setError(String(err));
      return;
    }
    const description = name.trim();
    if (recording && description) {
      // Checkpoint failure never blocks closing.
      try { await invoke('git_checkpoint', { description }); } catch {}
    }
    void getCurrentWindow().destroy();
  };

  const discardAndClose = () => void getCurrentWindow().destroy();

  const buttonBase =
    'px-3 py-1.5 text-[12px] rounded-[var(--radius-md)] cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-default';

  return (
    <div
      className="fixed inset-0 bg-[var(--color-bg-overlay,rgba(0,0,0,0.5))] z-50 flex items-center justify-center"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}
    >
      <div className="bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-lg)] w-[420px] max-w-[90%] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--color-border)]">
          <FileWarning size={16} className="text-[var(--color-warning)]" />
          <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Unsaved changes
          </span>
        </div>

        <div className="px-4 py-3 flex flex-col gap-3">
          <ul className="flex flex-col gap-1 max-h-[160px] overflow-y-auto">
            {dirtyTabs.map((t) => (
              <li key={t.path} className="text-[12px] text-[var(--color-text-secondary)] truncate" title={t.path}>
                {t.title}
                {t.externallyModified && (
                  <span className="ml-2 text-[10px] text-[var(--color-warning)]">also changed on disk</span>
                )}
              </li>
            ))}
          </ul>

          {undecided && (
            <p className="text-[10px] text-[var(--color-text-muted)]">
              No version will be recorded — versioning isn't set up for this folder yet.
            </p>
          )}

          {recording && (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--color-text-muted)]">
                Name this version (optional)
              </span>
              <input
                ref={inputRef}
                value={name}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveAndClose(); }}
                placeholder="e.g. Draft before review"
                className="px-2 py-1.5 text-[12px] rounded-[var(--radius-md)] bg-[var(--color-bg-secondary)] border border-[var(--color-border)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none focus:border-[var(--color-accent)]"
              />
            </label>
          )}

          {error && (
            <p className="text-[11px] text-[var(--color-error)] break-words">
              Couldn't save: {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-[var(--color-border)]">
          <button
            onClick={() => setOpen(false)}
            disabled={busy}
            className={`${buttonBase} text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]`}
          >
            Cancel
          </button>
          <button
            onClick={discardAndClose}
            disabled={busy}
            className={`${buttonBase} text-[var(--color-error)] hover:bg-[var(--color-bg-hover)]`}
          >
            Discard &amp; close
          </button>
          <button
            onClick={() => void saveAndClose()}
            disabled={busy}
            className={`${buttonBase} bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)]`}
          >
            {busy ? 'Saving…' : 'Save & close'}
          </button>
        </div>
      </div>
    </div>
  );
}
