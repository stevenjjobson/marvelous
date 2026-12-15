import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '../../stores/editorStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { saveFile } from '../../lib/save-file';
import { countLineChanges } from '../../lib/diff';
import type { EditorTab, RecordingMode } from '../../lib/types';
import { resolveRecordingMode } from '../../lib/recording';

/** Visible-impact save flow (operator ruling: a silent save is not
 * trusted — the panel shows what this save does to history BEFORE it
 * happens, and confirms what it did after). The two recording modes are
 * TABS, not settings: saving from a tab remembers it as this repo's mode
 * (last state = default). Vocabulary: the Record tab speaks "versions";
 * the Just-save tab may speak coder git nouns.
 */

const norm = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

export function SavePanel({ tab }: { tab: EditorTab }) {
  const setOpen = useEditorStore((s) => s.setSavePanelOpen);
  const setCompareState = useEditorStore((s) => s.setCompareState);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const recordingModes = useWorkspaceStore((s) => s.recordingModes);
  const lastRecordingMode = useWorkspaceStore((s) => s.lastRecordingMode);
  const setRecordingMode = useWorkspaceStore((s) => s.setRecordingMode);

  const git = workspace?.git ?? null;
  const repoRoot = git?.repo_root ?? null;
  const inRepo = repoRoot != null && (norm(tab.path) + '\\').startsWith(norm(repoRoot) + '\\');
  const canRecord = git != null && inRepo;
  // Explicit `| undefined`: without noUncheckedIndexedAccess the Record
  // index reads as always-present.
  const stored: RecordingMode | undefined = repoRoot != null ? recordingModes[repoRoot] : undefined;

  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  /** On-disk content at panel open; null = loading; '' also covers a
   *  missing file (new-file save). */
  const [baseline, setBaseline] = useState<string | null>(null);
  const [baselineMissing, setBaselineMissing] = useState(false);
  /** File content at HEAD — Compare's baseline (both tabs). null = not in
   *  history yet (or still loading) → Compare hidden. */
  const [headContent, setHeadContent] = useState<string | null>(null);
  /** Active tab = the mode this save will use. Default: repo's stored
   *  mode → last mode saved-with anywhere → record. */
  const [modeTab, setModeTab] = useState<RecordingMode>(
    repoRoot != null ? resolveRecordingMode(repoRoot, recordingModes, lastRecordingMode) : 'record',
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const openedFor = useRef(tab.path);

  const recording = canRecord && modeTab === 'record';

  // Rust derives the entry from the repo-relative path — mirror it exactly.
  const relPath = inRepo
    ? tab.path.slice(repoRoot!.length).replace(/^[\\/]+/, '').replace(/\\/g, '/')
    : tab.title;
  const entry = note.trim() || `Update ${relPath}`;

  // Baseline fetches: on-disk content (impact numbers — what this save
  // writes) and the file at HEAD (Compare — what changed since the last
  // version/commit). Different questions, different baselines.
  useEffect(() => {
    let alive = true;
    invoke<string>('read_file', { path: tab.path })
      .then((c) => { if (alive) setBaseline(c); })
      .catch(() => { if (alive) { setBaseline(''); setBaselineMissing(true); } });
    if (canRecord) {
      invoke<string>('git_file_at_commit', { path: tab.path, commitHash: 'HEAD' })
        .then((c) => { if (alive) setHeadContent(c); })
        .catch(() => {}); // not in history yet — Compare stays hidden
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tab switch must not save tab B against tab A's baseline.
  useEffect(() => {
    if (activeTabPath !== openedFor.current) setOpen(false);
  }, [activeTabPath, setOpen]);

  useEffect(() => { inputRef.current?.focus(); }, [modeTab]);

  // Dismiss: Esc + outside-mousedown (never mid-save).
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!busy && rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); setOpen(false); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [busy, setOpen]);

  const impact = useMemo(
    () => (baseline == null ? null : countLineChanges(baseline, tab.content)),
    [baseline, tab.content],
  );

  // ONE guarded confirm for every entry point: Save button, Enter in the
  // note field, and the App-level double-Ctrl+S event.
  const confirm = useCallback(async () => {
    if (busy || result || !tab.dirty) return;
    setBusy(true);
    setError(null);
    try {
      const { recorded } = await saveFile(tab.path, tab.content, {
        note: recording ? note.trim() || undefined : undefined,
        awaitCommit: true,
        commit: recording,
      });
      // Saving from a tab remembers it as this repo's mode (last state).
      if (canRecord && stored !== modeTab) setRecordingMode(repoRoot!, modeTab);
      if (recorded.kind === 'failed') {
        setBusy(false);
        setError(`Saved, but the version was not recorded: ${recorded.message}`);
        return;
      }
      setResult(
        recorded.kind === 'committed' ? `✓ Version recorded — “${entry}”`
        : recorded.kind === 'unchanged' ? 'Saved — no changes to record'
        : '✓ Saved',
      );
      setBusy(false);
      window.setTimeout(() => setOpen(false), 1500);
    } catch (err) {
      setBusy(false);
      setError(String(err));
    }
  }, [busy, result, tab, recording, canRecord, stored, modeTab, note, entry, repoRoot, setRecordingMode, setOpen]);

  useEffect(() => {
    const onConfirm = () => { void confirm(); };
    window.addEventListener('marvelous:save-confirm', onConfirm);
    return () => window.removeEventListener('marvelous:save-confirm', onConfirm);
  }, [confirm]);

  const compareChanges = () => {
    if (headContent == null) return;
    setCompareState({
      path: tab.path,
      fromHash: 'head',
      toHash: 'unsaved',
      // Per-tab dialect: versions on the record tab, git nouns on just-save.
      fromLabel: recording ? 'Last version' : 'Last commit',
      toLabel: 'Unsaved changes',
      fromContent: headContent,
      toContent: '', // substituted with the live buffer in EditorPane
    });
    setOpen(false);
  };

  // Branch context — surfaced only when warning-worthy.
  const branchNote = git && (git.is_worktree || (git.branch !== 'main' && git.branch !== 'master'))
    ? git.branch === 'HEAD' ? ' · detached'
      : ` · on ${git.branch}${git.is_worktree ? ' (worktree)' : ''}`
    : '';

  const impactText = impact == null ? 'measuring changes…'
    : baselineMissing ? `new file — ${impact.added} lines`
    : `+${impact.added} added · −${impact.removed} removed`;

  const modeTabButton = (m: RecordingMode, label: string) => (
    <button
      key={m}
      onClick={() => setModeTab(m)}
      disabled={busy || !!result}
      className={`flex-1 px-2 py-1 text-[11px] rounded-full cursor-pointer transition-colors
        ${modeTab === m
          ? 'bg-[var(--color-accent-muted)] text-[var(--color-accent)] font-medium'
          : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
        }`}
    >
      {label}
    </button>
  );

  return (
    <div
      ref={rootRef}
      data-popup className="absolute top-10 right-2 z-20 w-[320px] flex flex-col gap-2.5 p-3 bg-[var(--color-bg-secondary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-xl"
    >
      <div className="text-[12px] font-semibold text-[var(--color-text-primary)] truncate">
        Save {tab.title}
      </div>

      {/* Mode tabs — saving from a tab makes it this repo's default. */}
      {canRecord && (
        <div className="flex items-center gap-1 p-0.5 rounded-full border border-[var(--color-border)]">
          {modeTabButton('record', 'Record versions')}
          {modeTabButton('manual', 'Just save')}
        </div>
      )}

      {recording && (
        <input
          ref={inputRef}
          value={note}
          disabled={busy || !!result}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void confirm(); }}
          placeholder="What changed? (optional)"
          className="px-2 py-1.5 text-[12px] rounded-[var(--radius-sm)] bg-[var(--color-bg-primary)] border border-[var(--color-border)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none focus:border-[var(--color-accent)]"
        />
      )}

      {/* Impact region — the trust surface. */}
      {result ? (
        <p className="text-[11px] text-[var(--color-success)]">{result}</p>
      ) : recording ? (
        <div className="text-[11px] text-[var(--color-text-secondary)] leading-relaxed">
          <p>Records a version · {impactText}{branchNote}</p>
          <p className="text-[var(--color-text-muted)] truncate" title={entry}>entry: “{entry}”</p>
        </div>
      ) : canRecord ? (
        <div className="text-[11px] text-[var(--color-text-secondary)] leading-relaxed">
          <p>Save only — no version will be recorded · {impactText}</p>
          <p className="text-[var(--color-text-muted)]">
            This repo: {git!.uncommitted_count} uncommitted change{git!.uncommitted_count === 1 ? '' : 's'}{branchNote}
          </p>
        </div>
      ) : git ? (
        <p className="text-[11px] text-[var(--color-text-secondary)]">
          Outside this workspace's repository — save only · {impactText}
        </p>
      ) : (
        <p className="text-[11px] text-[var(--color-text-secondary)]">
          No version history — this folder isn't a repository · {impactText}
        </p>
      )}

      {error && (
        <p className="text-[11px] text-[var(--color-error)] break-words">{error}</p>
      )}

      <div className="flex items-center gap-2">
        {canRecord && headContent != null && !result && (
          <button
            onClick={compareChanges}
            disabled={busy}
            className="text-[10px] text-[var(--color-accent)] hover:underline cursor-pointer"
          >
            Compare
          </button>
        )}
        <div className="flex-1" />
        <button
          onClick={() => setOpen(false)}
          disabled={busy}
          className="px-2.5 py-1 text-[11px] rounded-[var(--radius-sm)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] cursor-pointer disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          onClick={() => void confirm()}
          disabled={busy || !!result}
          className="px-2.5 py-1 text-[11px] rounded-[var(--radius-sm)] bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] cursor-pointer disabled:opacity-50 disabled:cursor-default"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
