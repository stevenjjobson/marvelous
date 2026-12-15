import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Link, GitBranch, FileText, RotateCcw, Columns2 } from 'lucide-react';
import { useEditorStore } from '../../stores/editorStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useFileOperations } from '../../hooks/useFileOperations';
import { resolveWikilink, scanWikilinks } from '../../lib/wikilink';
import type { Backlink } from '../../lib/types';

interface GitLogEntry {
  hash: string;
  short_hash: string;
  message: string;
  author: string;
  timestamp: string;
}

// Editor side panel — wikilinks and/or git history for the currently open file.
// Each panel is independently toggled via the floating toolbar buttons.
// When both are active they stack vertically; when one is active it gets full height.
export function EditorSidePanel({ filePath }: { filePath: string }) {
  const wikilinksOpen = useEditorStore((s) => s.wikilinksOpen);
  const historyOpen = useEditorStore((s) => s.historyOpen);
  const bothVisible = wikilinksOpen && historyOpen;

  return (
    <div className="w-[240px] shrink-0 border-l border-[var(--color-border)] bg-[var(--color-bg-secondary)] flex flex-col h-full">
      {wikilinksOpen && (
        <div className={bothVisible ? 'flex-1 min-h-0 overflow-y-auto border-b border-[var(--color-border)]' : 'flex-1 overflow-y-auto'}>
          <div className="flex items-center px-2 py-1 text-[8px] uppercase tracking-wider text-[var(--color-text-muted)] font-semibold border-b border-[var(--color-border)]">
            <Link size={9} className="mr-1" /> Wikilinks
          </div>
          <WikilinksPanel filePath={filePath} />
        </div>
      )}
      {historyOpen && (
        <div className={bothVisible ? 'flex-1 min-h-0 overflow-y-auto' : 'flex-1 overflow-y-auto'}>
          <div className="flex items-center px-2 py-1 text-[8px] uppercase tracking-wider text-[var(--color-text-muted)] font-semibold border-b border-[var(--color-border)]">
            <GitBranch size={9} className="mr-1" /> History
          </div>
          <HistoryPanel filePath={filePath} />
        </div>
      )}
    </div>
  );
}

// ── Wikilinks panel ──

function WikilinksPanel({ filePath }: { filePath: string }) {
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [outgoing, setOutgoing] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const linkGraphVersion = useWorkspaceStore((s) => s.linkGraphVersion);
  const { openFileInEditor } = useFileOperations();
  const loadedFor = useRef<string | null>(null);

  // Rescans on linkGraphVersion as well as the path: a rename re-keys the tab
  // immediately but rewrites the inbound links only once the review is
  // confirmed, so keying on the path alone scanned in the gap between the two
  // and cached "no files link to this note" forever.
  useEffect(() => {
    // Only a new subject blanks the panel. The version also moves whenever
    // another tool adds or removes a file, and the list you are reading should
    // be replaced by the new one, not by "Loading...".
    if (loadedFor.current !== filePath) {
      loadedFor.current = filePath;
      setLoading(true);
    }
    // Ignore a response that lands after the subject moved on — these two
    // scans are workspace-wide and can easily be outrun by a second rename.
    let live = true;

    invoke<Backlink[]>('get_backlinks', { path: filePath })
      .then((b) => { if (live) setBacklinks(b); })
      .catch(() => { if (live) setBacklinks([]); });

    invoke<string>('read_file', { path: filePath })
      .then((content) => {
        if (!live) return;
        // The shared parser, not a fourth one. The pattern written here before
        // accepted '|' inside the target, so an aliased link listed as
        // "note|alias" and could not be opened.
        setOutgoing([...new Set(scanWikilinks(content).map((m) => m.stem))]);
      })
      .catch(() => { if (live) setOutgoing([]); })
      .finally(() => { if (live) setLoading(false); });

    return () => { live = false; };
  }, [filePath, linkGraphVersion]);

  const handleLinkClick = (noteName: string) => {
    // The shared resolver, so this pane opens exactly what the editor opens.
    // Matching on the exact stem alone meant it could not follow a link the
    // editor resolved through the tolerant spaces-hyphens form.
    const match = resolveWikilink(noteName, useWorkspaceStore.getState().markdownFiles);
    if (match) {
      void openFileInEditor(match.path);
    } else {
      console.warn(`Could not find file for wikilink: ${noteName}`);
    }
  };

  if (loading) {
    return <div className="p-3 text-[9px] text-[var(--color-text-muted)]">Loading...</div>;
  }

  return (
    <div className="p-2 space-y-3">
      {/* Backlinks — files linking TO this file */}
      <div>
        <h4 className="text-[8px] uppercase tracking-wider text-[var(--color-text-muted)] font-semibold mb-1 px-1">
          Backlinks ({backlinks.length})
        </h4>
        {backlinks.length === 0 ? (
          <p className="text-[9px] text-[var(--color-text-muted)] italic px-1">No files link to this note.</p>
        ) : (
          <div className="space-y-0.5">
            {backlinks.map((bl, i) => (
              <button
                key={i}
                onClick={() => {
                  void openFileInEditor(bl.path);
                }}
                className="w-full text-left px-1.5 py-1 rounded hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-1 text-[9px] text-[var(--color-text-secondary)]">
                  <FileText size={9} className="shrink-0 text-[var(--color-text-muted)]" />
                  <span className="truncate">{bl.title}</span>
                </div>
                <p className="text-[8px] text-[var(--color-text-muted)] truncate mt-0.5 pl-3">{bl.context}</p>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Outgoing — wikilinks FROM this file */}
      <div>
        <h4 className="text-[8px] uppercase tracking-wider text-[var(--color-text-muted)] font-semibold mb-1 px-1">
          Outgoing ({outgoing.length})
        </h4>
        {outgoing.length === 0 ? (
          <p className="text-[9px] text-[var(--color-text-muted)] italic px-1">No outgoing wikilinks.</p>
        ) : (
          <div className="space-y-0.5">
            {outgoing.map((link) => (
              <button
                key={link}
                onClick={() => handleLinkClick(link)}
                className="w-full text-left flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--color-bg-hover)] cursor-pointer text-[9px] text-[var(--color-accent)] transition-colors"
              >
                <Link size={8} className="shrink-0" />
                <span className="truncate">{link}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── History panel ──

function HistoryPanel({ filePath }: { filePath: string }) {
  const [commits, setCommits] = useState<GitLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDiff, setSelectedDiff] = useState<{ hash: string; diff: string } | null>(null);
  const setCompareState = useEditorStore((s) => s.setCompareState);

  useEffect(() => {
    setLoading(true);
    setSelectedDiff(null);
    invoke<GitLogEntry[]>('git_file_history', { path: filePath, limit: 30 })
      .then(setCommits)
      .catch(() => setCommits([]))
      .finally(() => setLoading(false));
  }, [filePath]);

  // Active compare state from the store — track which hashes are selected
  const compareState = useEditorStore((s) => s.compareState);

  const showDiff = async (hash: string) => {
    // If diff view is active and user clicks another commit, update the comparison
    if (compareState && hash !== compareState.fromHash) {
      try {
        // toContent: '' — EditorPane substitutes the LIVE buffer (same as
        // the save panel's pending compare), so "Current" is the tab, not a
        // disk snapshot that lies when the tab is dirty.
        const [fromContent, diff] = await Promise.all([
          invoke<string>('git_file_at_commit', { path: filePath, commitHash: hash }),
          invoke<string>('git_file_diff_range', { path: filePath, oldest: hash, newest: hash })
            .catch(() => '(diff unavailable)'),
        ]);
        const commit = commits.find((c) => c.hash === hash);
        setCompareState({
          path: filePath,
          fromHash: hash,
          toHash: 'current',
          fromLabel: `${commit?.short_hash ?? hash.slice(0, 7)} — ${formatDate(commit?.timestamp ?? '')}`,
          toLabel: 'Current',
          fromContent,
          toContent: '',
        });
        // Move the inline expansion to the clicked commit too — it used to
        // stay stuck on whichever commit initiated the compare.
        setSelectedDiff({ hash, diff });
      } catch { /* ignore */ }
      return;
    }

    if (selectedDiff?.hash === hash) {
      setSelectedDiff(null);
      return;
    }
    try {
      const diff = await invoke<string>('git_file_diff_range', { path: filePath, oldest: hash, newest: hash });
      setSelectedDiff({ hash, diff });
    } catch {
      setSelectedDiff({ hash, diff: '(diff unavailable)' });
    }
  };

  const startCompare = async (hash: string) => {
    // Immediately open diff: selected commit vs current tab content
    // (toContent: '' — EditorPane substitutes the live buffer).
    try {
      const fromContent = await invoke<string>('git_file_at_commit', { path: filePath, commitHash: hash });
      const commit = commits.find((c) => c.hash === hash);
      setCompareState({
        path: filePath,
        fromHash: hash,
        toHash: 'current',
        fromLabel: `${commit?.short_hash ?? hash.slice(0, 7)} — ${formatDate(commit?.timestamp ?? '')}`,
        toLabel: 'Current',
        fromContent,
        toContent: '',
      });
    } catch { /* ignore */ }
  };

  if (loading) {
    return <div className="p-3 text-[9px] text-[var(--color-text-muted)]">Loading...</div>;
  }

  if (commits.length === 0) {
    return <div className="p-3 text-[9px] text-[var(--color-text-muted)] italic">No git history for this file.</div>;
  }

  return (
    <div className="p-2 space-y-0.5">
      {/* Active comparison indicator */}
      {compareState && (
        <div className="px-1.5 py-1 mb-1 rounded bg-[var(--color-accent-muted)] text-[8px] text-[var(--color-accent)]">
          Comparing against current — click another commit to change
        </div>
      )}

      {commits.map((c, idx) => (
        <div key={c.hash}>
          <button
            onClick={() => showDiff(c.hash)}
            title={c.short_hash}
            className={`w-full text-left px-1.5 py-1.5 rounded hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors ${
              selectedDiff?.hash === c.hash ? 'bg-[var(--color-bg-hover)]' : ''
            } ${compareState?.fromHash === c.hash ? 'ring-1 ring-[var(--color-accent)] bg-[var(--color-accent-muted)]' : ''}`}
          >
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-[var(--color-text-secondary)] truncate">{formatDate(c.timestamp)}</span>
              {idx === 0 && <span className="px-1 rounded bg-[var(--color-accent-muted)] text-[var(--color-accent)] text-[7px] shrink-0">latest</span>}
              <span className="text-[7px] font-mono text-[var(--color-text-muted)] ml-auto shrink-0">{c.short_hash}</span>
            </div>
            <div className="text-[8px] text-[var(--color-text-muted)] truncate mt-0.5">{c.author}</div>
          </button>
          {selectedDiff?.hash === c.hash && (
            <div className="mx-1.5 mb-1">
              <div className="flex items-center gap-1 mb-1">
                {commits.length > 1 && (
                  <button
                    onClick={() => startCompare(c.hash)}
                    title="Compare with another version"
                    className="flex items-center gap-0.5 px-1.5 py-0.5 text-[8px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] cursor-pointer"
                  >
                    <Columns2 size={8} /> Compare
                  </button>
                )}
                <button onClick={async () => {
                  if (!confirm(`Revert to ${c.short_hash}?`)) return;
                  try {
                    // Manual recording mode reverts the bytes without
                    // writing a revert entry — history stays the user's.
                    const ws = useWorkspaceStore.getState();
                    const root = ws.workspace?.git?.repo_root;
                    const record = root != null && ws.recordingModes[root] === 'record';
                    await invoke('git_revert_file', { path: filePath, commitHash: c.hash, commit: record });
                    const content = await invoke<string>('read_file', { path: filePath });
                    useEditorStore.getState().reloadTab(filePath, content);
                  } catch (e) { console.error('Revert failed:', e); }
                }}
                  className="flex items-center gap-0.5 px-1.5 py-0.5 text-[8px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] cursor-pointer">
                  <RotateCcw size={8} /> Revert
                </button>
              </div>
              <DiffView diff={selectedDiff.diff} />
            </div>
          )}
        </div>
      ))}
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

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return iso.slice(0, 10);
  }
}
