import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Link, GitBranch, FileText } from 'lucide-react';
import { useEditorStore } from '../../stores/editorStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useFileOperations } from '../../hooks/useFileOperations';
import { loadBacklinks, type Backlinks } from '../../lib/backlinks';
import { resolveWikilink, scanWikilinks } from '../../lib/wikilink';
import { HistoryPanel } from './HistoryPanel';
import type { Backlink } from '../../lib/types';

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
          <HistoryPanel key={filePath} filePath={filePath} />
        </div>
      )}
    </div>
  );
}

// ── Wikilinks panel ──

function WikilinksPanel({ filePath }: { filePath: string }) {
  // null while the first scan for this file runs: "no links" is an answer, and
  // not one to give before looking.
  const [backlinks, setBacklinks] = useState<Backlinks | null>(null);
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
      setBacklinks(null);
    }
    // Ignore a response that lands after the subject moved on — these two
    // scans are workspace-wide and can easily be outrun by a second rename.
    let live = true;

    loadBacklinks(filePath)
      .then((b) => { if (live) setBacklinks(b); })
      .catch(() => { if (live) setBacklinks({ wiki: [], markdown: [] }); });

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
          Backlinks
        </h4>
        {backlinks === null ? (
          <p className="text-[9px] text-[var(--color-text-muted)] px-1">Looking…</p>
        ) : backlinks.wiki.length + backlinks.markdown.length === 0 ? (
          <p className="text-[9px] text-[var(--color-text-muted)] italic px-1">No files link to this note.</p>
        ) : (
          <div className="space-y-2">
            <BacklinkGroup
              label="Wikilinks"
              hint="Notes with a [[wikilink]] to this one. Renaming it offers to update these."
              links={backlinks.wiki}
              onOpen={(path) => void openFileInEditor(path)}
            />
            <BacklinkGroup
              label="Markdown links"
              hint="Notes with a [text](path) link to this one. Renaming it does not update these."
              links={backlinks.markdown}
              onOpen={(path) => void openFileInEditor(path)}
            />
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

function BacklinkGroup({ label, hint, links, onOpen }: {
  label: string;
  hint: string;
  links: Backlink[];
  onOpen: (path: string) => void;
}) {
  if (links.length === 0) return null;
  return (
    <div className="space-y-0.5">
      <div className="px-1.5 text-[8px] text-[var(--color-text-muted)]" title={hint}>
        {label} ({links.length})
      </div>
      {links.map((bl) => (
        <button
          key={bl.path}
          onClick={() => onOpen(bl.path)}
          title={bl.path}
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
  );
}
