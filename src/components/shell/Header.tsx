import { FolderOpen } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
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

  // Accent-tinted band: the titlebar's repo-bar toggle wears the same tint in
  // a matching square, so the control and the bar it collapses read as one
  // pair. The token is translucent, so it composites over the titlebar surface
  // correctly in light and dark themes alike.
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-accent-muted)] border-b border-[var(--color-border)] shrink-0">
      <button
        // With a workspace open the icon is a shortcut OUT to the OS file
        // manager (open_path_default opens the folder itself; reveal_in_explorer
        // would select it in its parent instead). Picking a different folder
        // moves to right-click, since the sidebar and pins already cover
        // switching and this button no longer has a label to explain itself.
        onClick={() => {
          if (workspace) void invoke('open_path_default', { path: workspace.path });
          else void pickFolder();
        }}
        onContextMenu={(e) => { e.preventDefault(); void pickFolder(); }}
        className="flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-[var(--radius-sm)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors shrink-0"
        title={
          workspace
            ? `Show ${workspace.name} in the file manager — right-click to open a different folder`
            : 'Open a folder of markdown files'
        }
      >
        <FolderOpen size={13} />
        {/* Name shown only when there is no workspace, where it doubles as the
            call to action. With one open, the sidebar's Workspace badge already
            names it directly below — repeating it here is redundant. */}
        {!workspace && 'Open Folder'}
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
