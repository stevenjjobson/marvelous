import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ChevronDown, ChevronRight, ChevronUp, Copy, FileText, FolderOpen, GitBranch, GitCommit, Minus, Plus, RefreshCw, Terminal, X } from 'lucide-react';
import { invoke as invokeCmd } from '@tauri-apps/api/core';
import { UniversalContextMenu } from '../shared/UniversalContextMenu';
import { VersionNames } from './VersionNames';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { resolveRecordingMode } from '../../lib/recording';
import { groupHistory, spanLabel, timeLabel, type HistoryGroup } from '../../lib/history-view';
import type { CommitDetails, GitLogEntry, GitStatus, RecordingMode } from '../../lib/types';

/**
 * Header git badge + repository history overlay, adapted from an earlier
 * StatusBar git pill → ProjectHistoryOverlay pattern. The chevron on the
 * badge opens a 90%-surface modal: commit list on the left, full commit
 * details (subject, body, per-file +/- stats) on the right. Rendered only
 * when the workspace has a repo.
 */
export function GitBadge() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const recordingModes = useWorkspaceStore((s) => s.recordingModes);
  const lastRecordingMode = useWorkspaceStore((s) => s.lastRecordingMode);
  const [open, setOpen] = useState(false);
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const setRecordingMode = useWorkspaceStore((s) => s.setRecordingMode);
  const refreshGit = useWorkspaceStore((s) => s.refreshGit);

  const git = workspace?.git ?? null;
  if (!workspace) return null;
  if (!git) {
    return (
      <span
        className="h-full px-1.5 flex items-center shrink-0 text-[var(--color-text-secondary)]"
        title="This folder is not a git repository — version history is unavailable. Marvelous never creates one for you."
      >
        no git
      </span>
    );
  }

  // Whether Marvelous commits your saves here is otherwise invisible until you
  // open the save panel — and "Just save" is the right answer for a repo that
  // commits itself, so the setting has to be legible from the outside.
  const mode = resolveRecordingMode(git.repo_root, recordingModes, lastRecordingMode);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="h-full px-1.5 flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
        onContextMenu={(e) => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY }); }}
        title={`Git repository at ${git.repo_root}
${modeBlurb(mode)}
Click for history, right-click for more`}
      >
        <GitBranch size={11} />
        {git.branch}
        {!git.is_clean && (
          <span className="text-[var(--color-warning)]" title={`${git.uncommitted_count} uncommitted change(s)`}>
            ●{git.uncommitted_count}
          </span>
        )}
        <ChevronUp size={11} />
      </button>
      <button
        onClick={() => setRecordingMode(git.repo_root, mode === 'record' ? 'manual' : 'record')}
        title={`${modeBlurb(mode)}
Click to switch.`}
        className="h-full px-1.5 flex items-center gap-1 shrink-0 cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
      >
        <span className="text-[var(--color-text-secondary)]">Versions:</span>
        <span className={mode === 'record' ? 'text-[var(--color-success)]' : 'text-[var(--color-text-secondary)]'}>
          {mode === 'record' ? 'on' : 'off'}
        </span>
      </button>
      {open && <RepoHistoryOverlay git={git} mode={mode} onClose={() => setOpen(false)} />}
      {ctx && (
        <UniversalContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            { label: 'Repository history', icon: GitCommit, action: () => setOpen(true) },
            {
              label: mode === 'record' ? 'Stop recording versions' : 'Record versions',
              icon: GitBranch,
              action: () => setRecordingMode(git.repo_root, mode === 'record' ? 'manual' : 'record'),
            },
            { label: 'Refresh git status', icon: RefreshCw, action: () => void refreshGit() },
            { label: '', action: () => {}, divider: true },
            { label: 'Copy repository path', icon: Copy, action: () => void navigator.clipboard.writeText(git.repo_root) },
            { label: 'Open repository folder', icon: FolderOpen, action: () => void invokeCmd('reveal_in_explorer', { path: git.repo_root }) },
            { label: 'Open in terminal', icon: Terminal, action: () => void invokeCmd('open_in_shell', { path: git.repo_root }) },
          ]}
        />
      )}
    </>
  );
}

/** One sentence per mode, naming git outright. Used by the badge tooltip, the
 *  status-bar control and the overlay, so all three explain it identically.
 *
 *  The "off" wording leads with the reassurance rather than the restriction:
 *  the question someone actually has when they turn this off is whether their
 *  file still saves, and it does — only the commit stops. */
function modeBlurb(mode: RecordingMode): string {
  return mode === 'record'
    ? 'Versions on — every save also makes a git commit in this repository.'
    : 'Versions off — files still save normally, and Marvelous makes no git commits here.';
}

const PAGE = 200;

/** Only Marvelous's own unannotated saves collapse here. A message somebody
 *  wrote says what that commit was for, and grouping by the clock alone would
 *  bury most of a code repository's log. */
const bothAutomatic = (a: GitLogEntry, b: GitLogEntry) => a.auto_message && b.auto_message;

function RepoHistoryOverlay({ git, mode, onClose }: { git: GitStatus; mode: RecordingMode; onClose: () => void }) {
  const refreshGit = useWorkspaceStore((s) => s.refreshGit);
  const setRecordingMode = useWorkspaceStore((s) => s.setRecordingMode);
  const [commits, setCommits] = useState<GitLogEntry[]>([]);
  const [limit, setLimit] = useState(PAGE);
  // Runs of saves currently unfolded, by their oldest commit's hash.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Refresh the badge status alongside the log.
  useEffect(() => { void refreshGit(); }, [refreshGit]);

  useEffect(() => {
    let live = true;
    invoke<GitLogEntry[]>('git_repo_log', { limit })
      .then((log) => { if (live) setCommits(log); })
      .catch(() => { if (live) setCommits([]); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [limit]);

  const days = useMemo(() => groupHistory(commits, bothAutomatic), [commits]);

  // ESC closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pickCommit = async (hash: string) => {
    setSelected(hash);
    setLoadingDetails(true);
    try {
      setDetails(await invoke<CommitDetails>('git_commit_details', { commitHash: hash }));
    } catch {
      setDetails(null);
    } finally {
      setLoadingDetails(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-[var(--color-bg-overlay,rgba(0,0,0,0.5))] z-50 flex items-center justify-center"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-lg)] w-[90%] h-[90%] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--color-border)] shrink-0">
          <div className="flex items-center gap-2.5 text-[13px] text-[var(--color-text-secondary)]">
            <GitCommit size={16} className="text-[var(--color-accent)]" />
            <span className="font-semibold text-[var(--color-text-primary)]">Repository History</span>
            <span className="flex items-center gap-1 text-[12px]">
              <GitBranch size={13} />
              {git.branch}
            </span>
            {git.is_clean ? (
              <span className="text-[12px] text-[var(--color-success)]">clean</span>
            ) : (
              <span className="text-[12px] text-[var(--color-warning)]">{git.uncommitted_count} uncommitted</span>
            )}
            <span className="text-[11px] text-[var(--color-text-muted)] truncate max-w-[300px]" title={git.repo_root}>
              {git.repo_root}
            </span>
            {/* The one always-reachable place to change this: a flat workspace
                has no folder rows to right-click. */}
            <button
              onClick={() => setRecordingMode(git.repo_root, mode === 'record' ? 'manual' : 'record')}
              title={`${modeBlurb(mode)}
Click to switch.`}
              className="flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-[var(--radius-sm)] cursor-pointer transition-colors bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-active)] hover:text-[var(--color-text-primary)]"
            >
              <GitCommit size={12} />
              {mode === 'record' ? 'Recording versions' : 'Just saving'}
            </button>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
            title="Close (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        {/* Two-pane body */}
        <div className="flex-1 flex min-h-0">
          {/* Left pane — commit list */}
          <div className="w-2/5 border-r border-[var(--color-border)] flex flex-col min-h-0">
            <div className="px-4 py-2 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
              <span className="text-[11px] text-[var(--color-text-muted)] font-medium uppercase tracking-wider">
                Commits
              </span>
              {commits.length > 0 && (
                <span className="text-[11px] text-[var(--color-text-muted)]">{commits.length}</span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto">
              {loading ? (
                <div className="p-4 text-[12px] text-[var(--color-text-muted)] italic">Loading…</div>
              ) : commits.length === 0 ? (
                <div className="p-4 text-[12px] text-[var(--color-text-muted)] italic">No commits yet.</div>
              ) : (
                <>
                  {days.map((day, d) => (
                    <div key={`${day.label}-${d}`}>
                      <div className="sticky top-0 px-4 py-1 text-[11px] font-medium bg-[var(--color-bg-secondary)] text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                        {day.label}
                      </div>
                      {day.groups.map((group) => {
                        const id = group[group.length - 1].hash;
                        const folds = group.length > 1;
                        const open = !folds || unfolded.has(id);
                        return (
                          <div key={id}>
                            {folds && (
                              <SavesRow
                                group={group}
                                open={open}
                                onClick={() => setUnfolded((prev) => {
                                  const next = new Set(prev);
                                  if (!next.delete(id)) next.add(id);
                                  return next;
                                })}
                              />
                            )}
                            {open && group.map((c) => (
                              <button
                                key={c.hash}
                                onClick={() => { void pickCommit(c.hash); }}
                                className={`w-full text-left pr-4 py-2.5 border-b border-[var(--color-border)] transition-colors cursor-pointer ${folds ? 'pl-9' : 'pl-4'} ${
                                  selected === c.hash
                                    ? 'bg-[var(--color-accent-muted)] text-[var(--color-text-primary)]'
                                    : 'hover:bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]'
                                }`}
                              >
                                <div className="text-[13px] leading-snug line-clamp-2">{c.message.split('\n')[0]}</div>
                                <VersionNames group={[c]} size={11} />
                                <div className="flex items-center gap-2.5 mt-1">
                                  <span className="text-[11px] font-mono text-[var(--color-accent)]">{c.short_hash}</span>
                                  <span className="text-[11px] text-[var(--color-text-muted)] truncate">{c.author}</span>
                                  <span className="text-[11px] text-[var(--color-text-muted)] ml-auto shrink-0">
                                    {timeLabel(c)}
                                  </span>
                                </div>
                              </button>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                  {commits.length >= limit && (
                    <button
                      onClick={() => setLimit(limit + PAGE)}
                      className="w-full px-4 py-2.5 text-[12px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
                    >
                      Show older
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Right pane — commit details */}
          <div className="flex-1 flex flex-col min-h-0">
            {!selected ? (
              <div className="flex-1 flex items-center justify-center text-[13px] text-[var(--color-text-muted)] italic">
                Select a commit to view details
              </div>
            ) : loadingDetails ? (
              <div className="p-4 text-[12px] text-[var(--color-text-muted)] italic">Loading…</div>
            ) : !details ? (
              <div className="p-4 text-[12px] text-[var(--color-text-muted)] italic">Details unavailable.</div>
            ) : (
              <div className="flex-1 overflow-y-auto p-5">
                <div className="text-[15px] font-semibold text-[var(--color-text-primary)] mb-1.5">
                  {details.subject}
                </div>
                {details.body && (
                  <pre
                    className="text-[13px] text-[var(--color-text-secondary)] whitespace-pre-wrap mb-4 leading-relaxed"
                    style={{ fontFamily: 'var(--font-ui)' }}
                  >
                    {details.body}
                  </pre>
                )}
                <div className="flex items-center gap-4 text-[12px] text-[var(--color-text-muted)] mb-4 pb-4 border-b border-[var(--color-border)]">
                  <span className="font-mono text-[var(--color-accent)]">{details.short_hash}</span>
                  <span>{details.author}</span>
                  <span>{new Date(details.timestamp).toLocaleString()}</span>
                </div>

                <div className="text-[11px] font-medium text-[var(--color-text-muted)] uppercase tracking-wider mb-2.5">
                  Files Changed ({details.files.length})
                  {(details.total_insertions > 0 || details.total_deletions > 0) && (
                    <span className="ml-2.5 normal-case text-[12px]">
                      <span className="text-[var(--color-success)]">+{details.total_insertions}</span>{' '}
                      <span className="text-[var(--color-error)]">-{details.total_deletions}</span>
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  {details.files.map((f) => (
                    <div
                      key={f.path}
                      className="flex items-center gap-2.5 px-2.5 py-1.5 text-[12px] hover:bg-[var(--color-bg-hover)] rounded"
                    >
                      <FileText size={13} className="shrink-0 text-[var(--color-text-muted)]" />
                      <span className="flex-1 truncate font-mono text-[var(--color-text-secondary)]" title={f.path}>
                        {f.path}
                      </span>
                      {f.insertions > 0 && (
                        <span className="text-[var(--color-success)] flex items-center gap-0.5 shrink-0">
                          <Plus size={11} />{f.insertions}
                        </span>
                      )}
                      {f.deletions > 0 && (
                        <span className="text-[var(--color-error)] flex items-center gap-0.5 shrink-0">
                          <Minus size={11} />{f.deletions}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A run of saves nobody annotated, folded into one line. */
function SavesRow({ group, open, onClick }: { group: HistoryGroup; open: boolean; onClick: () => void }) {
  // Every message here is a verb and a path (see auto_message in git.rs).
  const files = new Set(group.map((c) => c.message.slice(c.message.indexOf(' ') + 1)));
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      onClick={onClick}
      aria-expanded={open}
      title={[...files].join('\n')}
      className="w-full text-left flex items-center gap-1.5 px-4 py-2.5 border-b border-[var(--color-border)] transition-colors cursor-pointer hover:bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]"
    >
      <Chevron size={13} className="shrink-0 text-[var(--color-text-muted)]" />
      <div className="min-w-0">
        <div className="text-[13px] truncate">
          {group.length} saves to {files.size === 1 ? [...files][0] : `${files.size} files`}
        </div>
        {!open && <VersionNames group={group} size={11} />}
      </div>
      <span className="text-[11px] text-[var(--color-text-muted)] ml-auto shrink-0">{spanLabel(group)}</span>
    </button>
  );
}
