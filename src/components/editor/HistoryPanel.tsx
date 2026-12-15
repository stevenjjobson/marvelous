import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ChevronDown, ChevronRight, Columns2, RotateCcw } from 'lucide-react';
import { useDialogStore } from '../../stores/dialogStore';
import { useEditorStore } from '../../stores/editorStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { shouldRecord } from '../../lib/file-ops';
import { basename } from '../../lib/path';
import { VersionNames } from '../git/VersionNames';
import {
  authorsOf, groupHistory, notesOf, spanLabel, timeLabel, versionLabel,
  type HistoryGroup,
} from '../../lib/history-view';
import type { GitLogEntry } from '../../lib/types';

const PAGE = 200;

/** An entry's combined change is only true of versions that follow on from one
 *  another, so interleaved branches stay apart however close in time. */
const followsOn = (newer: GitLogEntry) => newer.continues_older;

/**
 * One file's versions, grouped into stretches of work under day headings.
 *
 * Mount with `key={filePath}`: every piece of state below belongs to one file,
 * and a fresh mount is what stops a slow reply for the last file landing in
 * this one.
 */
export function HistoryPanel({ filePath }: { filePath: string }) {
  const [log, setLog] = useState<GitLogEntry[] | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [focusTick, setFocusTick] = useState(0);
  // Hashes rather than positions, so both survive a reload that adds entries.
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [openVersion, setOpenVersion] = useState<string | null>(null);
  const compare = useEditorStore((s) => (s.compareState?.path === filePath ? s.compareState : null));
  const setCompareState = useEditorStore((s) => s.setCompareState);
  const head = useWorkspaceStore((s) => s.workspace?.git?.head ?? null);

  // `head` catches our own commits. Focus catches everyone else's: nothing
  // watches .git, and coming back to the window is when it gets noticed.
  useEffect(() => {
    const onFocus = () => setFocusTick((n) => n + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // The old list stays up while the new one loads, so a reload never flickers.
  useEffect(() => {
    let live = true;
    invoke<GitLogEntry[]>('git_file_history', { path: filePath, limit })
      .then((next) => { if (live) setLog(next); })
      .catch(() => { if (live) setLog([]); });
    return () => { live = false; };
  }, [filePath, limit, head, focusTick]);

  const days = useMemo(() => groupHistory(log ?? [], followsOn), [log]);

  // Replies can land out of order; only the latest click may open a compare.
  const latestCompare = useRef(0);
  const startCompare = async (version: GitLogEntry) => {
    const request = ++latestCompare.current;
    try {
      const fromContent = await invoke<string>('git_file_at_commit', { path: filePath, commitHash: version.hash });
      if (request !== latestCompare.current) return;
      // The tab can change while that loads, and EditorPane drops a compare
      // that is not for the active tab.
      if (useEditorStore.getState().activeTabPath !== filePath) return;
      setCompareState({
        path: filePath,
        fromHash: version.hash,
        toHash: 'current',
        fromLabel: versionLabel(version),
        toLabel: 'Current',
        fromContent,
        // EditorPane substitutes the LIVE buffer, so "Current" is the tab, not
        // a disk snapshot that lies when the tab is dirty.
        toContent: '',
      });
    } catch (err) {
      console.error('Compare failed:', err);
    }
  };

  const askRevert = async (version: GitLogEntry) => {
    const record = shouldRecord(filePath);
    // Saved, but in no version: written with versions off, or by an agent
    // nobody has committed for. Git cannot bring that back. If the check
    // itself fails, warn: a needless warning costs less than a lost page.
    const unrecorded = await invoke<boolean>('git_has_unrecorded_text', { path: filePath }).catch(() => true);
    if (useEditorStore.getState().activeTabPath !== filePath) return;
    const dirty = useEditorStore.getState().tabs.find((t) => t.path === filePath)?.dirty;
    useDialogStore.getState().ask({
      kind: 'confirm',
      title: `Go back to ${versionLabel(version)}?`,
      message: [
        `${basename(filePath)} will be replaced with that version.`,
        unrecorded ? 'The text saved there now was never recorded as a version, and will be lost.' : '',
        dirty ? 'Your unsaved changes will be lost.' : '',
        record ? 'Going back is recorded as a new version.' : '',
      ].filter(Boolean).join(' '),
      confirmLabel: 'Revert',
      danger: !!dirty || unrecorded,
      onConfirm: async () => {
        await invoke('git_revert_file', { path: filePath, commitHash: version.hash, commit: record });
        const content = await invoke<string>('read_file', { path: filePath });
        useEditorStore.getState().reloadTab(filePath, content);
        void useWorkspaceStore.getState().refreshGit();
      },
    });
  };

  // While comparing, a click also moves the comparison.
  const follow = (version: GitLogEntry) => {
    if (compare && !version.deleted && compare.fromHash !== version.hash) void startCompare(version);
  };

  if (log === null) {
    return <div className="p-3 text-[9px] text-[var(--color-text-muted)]">Loading...</div>;
  }
  if (log.length === 0) {
    return <div className="p-3 text-[9px] text-[var(--color-text-muted)] italic">No versions of this file yet.</div>;
  }

  const details = (newest: GitLogEntry, oldest: GitLogEntry) => (
    <VersionDetails
      filePath={filePath}
      newest={newest}
      oldest={oldest}
      onCompare={() => void startCompare(newest)}
      onRevert={() => void askRevert(newest)}
    />
  );

  return (
    <div className="p-2">
      {compare && (
        <div className="px-1.5 py-1 mb-1 rounded bg-[var(--color-accent-muted)] text-[8px] text-[var(--color-accent)]">
          Comparing with current. Click another version to change.
        </div>
      )}

      {days.map((day, d) => (
        <div key={`${day.label}-${d}`} className="mb-2">
          <div className="px-1.5 py-0.5 text-[8px] uppercase tracking-wider font-semibold text-[var(--color-text-muted)]">
            {day.label}
          </div>
          {day.groups.map((group) => {
            const newest = group[0];
            const oldest = group[group.length - 1];
            const open = openGroup !== null && group.some((v) => v.hash === openGroup);
            return (
              <div key={oldest.hash}>
                <GroupRow
                  group={group}
                  open={open}
                  compared={group.some((v) => v.hash === compare?.fromHash)}
                  onClick={() => {
                    setOpenGroup(open ? null : oldest.hash);
                    setOpenVersion(null);
                    if (!open) follow(newest);
                  }}
                />
                {open && (
                  <div className="ml-[9px] pl-1.5 mb-1.5 border-l border-[var(--color-border)]">
                    {details(newest, oldest)}
                    {group.length > 1 && group.map((v) => (
                      <div key={v.hash}>
                        <button
                          onClick={() => {
                            const opening = openVersion !== v.hash;
                            setOpenVersion(opening ? v.hash : null);
                            if (opening) follow(v);
                          }}
                          title={tooltip([v])}
                          className={`w-full text-left px-1.5 py-1 rounded cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)] text-[8px] ${
                            compare?.fromHash === v.hash ? 'bg-[var(--color-accent-muted)]' : ''
                          }`}
                        >
                          <div className="flex items-baseline gap-1.5">
                            <span className="shrink-0 text-[var(--color-text-secondary)]">{timeLabel(v)}</span>
                            <span className="truncate text-[var(--color-text-muted)]">{notesOf([v])[0] ?? v.author}</span>
                          </div>
                          <VersionNames group={[v]} size={8} />
                        </button>
                        {openVersion === v.hash && details(v, v)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}

      {log.length >= limit && (
        <button
          onClick={() => setLimit(limit + PAGE)}
          className="w-full px-1.5 py-1 text-[9px] rounded text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
        >
          Show older
        </button>
      )}
    </div>
  );
}

function GroupRow({ group, open, compared, onClick }: {
  group: HistoryGroup;
  open: boolean;
  compared: boolean;
  onClick: () => void;
}) {
  const notes = notesOf(group);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      onClick={onClick}
      title={tooltip(group)}
      aria-expanded={open}
      className={`w-full text-left flex gap-1 px-1 py-1 rounded cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)] ${
        compared ? 'ring-1 ring-[var(--color-accent)] bg-[var(--color-accent-muted)]' : open ? 'bg-[var(--color-bg-hover)]' : ''
      }`}
    >
      <Chevron size={9} className="shrink-0 mt-[2px] text-[var(--color-text-muted)]" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="text-[9px] text-[var(--color-text-secondary)] truncate">{spanLabel(group)}</span>
          {group.length > 1 && (
            <span className="ml-auto shrink-0 text-[8px] text-[var(--color-text-muted)]">{group.length} versions</span>
          )}
        </div>
        <VersionNames group={group} size={8} />
        {notes.length > 0 && (
          <div className="flex gap-1 text-[8px] mt-0.5 text-[var(--color-text-secondary)]">
            <span className="truncate">{notes[0]}</span>
            {notes.length > 1 && <span className="shrink-0 text-[var(--color-text-muted)]">+{notes.length - 1}</span>}
          </div>
        )}
        <div className="text-[8px] text-[var(--color-text-muted)] truncate mt-0.5">{authorsOf(group).join(', ')}</div>
      </div>
    </button>
  );
}

/** Where the git detail lives: anyone who wants the hash can hover for it. */
function tooltip(group: HistoryGroup): string {
  const shown = group.slice(0, 12).map((v) => `${v.short_hash}  ${timeLabel(v)}  ${v.message.split('\n')[0]}`);
  if (group.length > shown.length) shown.push(`and ${group.length - shown.length} more`);
  return shown.join('\n');
}

/** What changed from just before `oldest` to `newest`, and what can be done
 *  with `newest`. */
function VersionDetails({ filePath, newest, oldest, onCompare, onRevert }: {
  filePath: string;
  newest: GitLogEntry;
  oldest: GitLogEntry;
  onCompare: () => void;
  onRevert: () => void;
}) {
  const [diff, setDiff] = useState<string | null>(null);
  const [from, to] = [oldest.hash, newest.hash];

  useEffect(() => {
    let live = true;
    invoke<string>('git_file_diff_range', { path: filePath, oldest: from, newest: to })
      .then((d) => { if (live) setDiff(d); })
      .catch(() => { if (live) setDiff('(changes unavailable)'); });
    return () => { live = false; };
  }, [filePath, from, to]);

  const button =
    'flex items-center gap-0.5 px-1.5 py-0.5 text-[8px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] cursor-pointer';

  return (
    <div className="py-1">
      {newest.deleted ? (
        // No text to compare with or go back to.
        <p className="mb-1 text-[8px] italic text-[var(--color-text-muted)]">The file was deleted here.</p>
      ) : (
        <div className="flex items-center gap-1 mb-1">
          <button onClick={onCompare} title="Show this version beside the current one" className={button}>
            <Columns2 size={8} /> Compare
          </button>
          <button onClick={onRevert} title="Go back to this version" className={button}>
            <RotateCcw size={8} /> Revert
          </button>
        </div>
      )}
      {diff !== null && <DiffView diff={diff || '(no change to the text)'} />}
    </div>
  );
}

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="p-2 text-[8px] font-mono bg-[var(--color-bg-editor)] rounded border border-[var(--color-border)] overflow-x-auto max-h-48 overflow-y-auto whitespace-pre">
      {diff.split('\n').map((line, i) => (
        <span key={i} className={line.startsWith('+') ? 'text-[var(--color-success)]' : line.startsWith('-') ? 'text-[var(--color-error)]' : 'text-[var(--color-text-muted)]'}>
          {line}{'\n'}
        </span>
      ))}
    </pre>
  );
}
