import { useState } from 'react';
import { Folder, FolderOpen, GitBranch, PinOff, Plus, RefreshCw } from 'lucide-react';
import { UniversalContextMenu, type ContextMenuItem } from '../shared/UniversalContextMenu';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { chooseFolder } from '../../lib/config';
import { basename } from '../../lib/path';
import type { GitStatus } from '../../lib/types';

/** Monitor glyph: a git branch for repositories, coloured by state — success
 *  when clean, warning when there is uncommitted work — and a plain folder for
 *  anything that is not a repository.
 *
 *  Two coloured dots and a hollow one said "these differ" without saying how,
 *  and the hollow one was the least legible thing in the bar. The shape now
 *  carries the kind and the colour carries the state, so a glance answers both
 *  questions instead of neither. */
function StateGlyph({ status }: { status: GitStatus | null | undefined }) {
  if (!status) {
    return <Folder size={11} className="shrink-0 text-[var(--color-text-secondary)]" aria-hidden />;
  }
  return (
    <GitBranch
      size={11}
      className={`shrink-0 ${status.is_clean ? 'text-[var(--color-success)]' : 'text-[var(--color-warning)]'}`}
      aria-hidden
    />
  );
}

function monitorTitle(path: string, status: GitStatus | null | undefined): string {
  if (!status) return `${path} — not a git repo`;
  // (worktree) makes two worktrees of one repo read as distinct monitors.
  return `${path} — ${status.branch}${status.is_worktree ? ' (worktree)' : ''}, ${
    status.is_clean ? 'clean' : `${status.uncommitted_count} uncommitted`
  }`;
}

/**
 * Header repo monitors: one chip per pinned repo/folder — git state dot +
 * name — backed by config.pinned_workspaces (separate from Explorer
 * favorites). Click switches workspace; right-click opens/refreshes/unpins;
 * + pins a new folder. State refresh is event-driven (launch, focus, pin
 * add, workspace switch, saves) — never polled.
 */
export function WorkspacePins() {
  const pins = useWorkspaceStore((s) => s.pinnedWorkspaces);
  const pinStatuses = useWorkspaceStore((s) => s.pinStatuses);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const openWorkspaceAndRemember = useWorkspaceStore((s) => s.openWorkspaceAndRemember);
  const addPinnedWorkspace = useWorkspaceStore((s) => s.addPinnedWorkspace);
  const removePinnedWorkspace = useWorkspaceStore((s) => s.removePinnedWorkspace);
  const refreshPinStatuses = useWorkspaceStore((s) => s.refreshPinStatuses);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);

  const menuItems = (path: string): ContextMenuItem[] => [
    { label: 'Open as Workspace', icon: FolderOpen, action: () => void openWorkspaceAndRemember(path) },
    { label: 'Refresh git state', icon: RefreshCw, action: () => void refreshPinStatuses() },
    { divider: true, label: '', action: () => {} },
    { label: 'Unpin', icon: PinOff, danger: true, action: () => removePinnedWorkspace(path) },
  ];

  return (
    <div className="flex-1 min-w-0 flex items-center justify-center gap-1.5 overflow-x-auto px-1">
      {pins.map((path) => {
        const active = workspace?.path === path;
        return (
          <button
            key={path}
            title={monitorTitle(path, pinStatuses[path])}
            onClick={() => { if (!active) void openWorkspaceAndRemember(path); }}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, path }); }}
            className={`flex items-center gap-1.5 px-2 pt-0.5 pb-1 text-[12px] whitespace-nowrap cursor-pointer transition-colors border-b-2
              ${active
                // Opaque chip + accent ring, not the muted tint: the header
                // band now wears accent-muted itself, so the old chip would
                // vanish into it. Solid-accent fill was the other option, but
                // accent-on-dark text falls under 4:1 in some themes — an
                // opaque bg-primary chip keeps the app's standard
                // accent-on-primary contrast and still lifts off the band.
                ? 'border-[var(--color-accent)] text-[var(--color-accent)] font-medium'
                : 'border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border)]'
              }`}
          >
            <StateGlyph status={pinStatuses[path]} />
            {basename(path)}
          </button>
        );
      })}
      <button
        onClick={() => {
          void chooseFolder('Pin a folder or repo').then((chosen) => { if (chosen) addPinnedWorkspace(chosen); });
        }}
        title="Pin a folder or repo to the header"
        className="p-1 rounded-[var(--radius-sm)] shrink-0 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
      >
        <Plus size={12} />
      </button>
      {menu && (
        <UniversalContextMenu x={menu.x} y={menu.y} items={menuItems(menu.path)} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
