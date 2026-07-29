import { FolderOpen } from 'lucide-react';
import { GitBadge } from '../git/GitBadge';
import { WorkspacePins } from './WorkspacePins';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { chooseFolder } from '../../lib/config';

export function Header() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const openWorkspaceAndRemember = useWorkspaceStore((s) => s.openWorkspaceAndRemember);

  const pickFolder = async () => {
    const chosen = await chooseFolder();
    if (chosen) await openWorkspaceAndRemember(chosen);
  };

  return (
    <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-bg-secondary)] border-b border-[var(--color-border)] shrink-0">
      <button
        onClick={() => { void pickFolder(); }}
        className="flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-[var(--radius-sm)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors"
        title="Open a folder of markdown files"
      >
        <FolderOpen size={13} />
        {workspace ? workspace.name : 'Open Folder'}
      </button>
      <GitBadge />
      {workspace && !workspace.git && (
        <span
          className="px-2 py-0.5 text-[10px] rounded-full bg-[var(--color-bg-hover)] text-[var(--color-text-muted)]"
          title="This folder is not a git repository — version history is unavailable"
        >
          no git
        </span>
      )}
      <WorkspacePins />
    </div>
  );
}
