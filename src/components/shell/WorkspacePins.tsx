import { useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Copy, ExternalLink, Folder, GitBranch, Library, Pin, PinOff, Plus, RefreshCw, Terminal, X } from 'lucide-react';
import { UniversalContextMenu, type ContextMenuItem } from '../shared/UniversalContextMenu';
import { useWorkspaceStore, temporaryWorkspaces } from '../../stores/workspaceStore';
import { WorkspaceHistory } from './WorkspaceHistory';
import { chooseFolder } from '../../lib/config';
import { basename, samePath } from '../../lib/path';
import type { GitStatus } from '../../lib/types';

/** Monitor glyph: a git branch for repositories, coloured by state — success
 *  when clean, warning when there is uncommitted work — and a plain folder for
 *  anything that is not a repository.
 *
 *  Two coloured dots and a hollow one said "these differ" without saying how,
 *  and the hollow one was the least legible thing in the bar. The shape now
 *  carries the kind and the colour carries the state, so a glance answers both
 *  questions instead of neither. */
function StateGlyph({ status, isVault }: { status: GitStatus | null | undefined; isVault?: boolean }) {
  // Colour is the same in every case, so the two axes stay independent: a
  // coloured glyph means tracked, a neutral one means not.
  const tone = !status
    ? 'text-[var(--color-text-secondary)]'
    : status.is_clean
      ? 'text-[var(--color-success)]'
      : 'text-[var(--color-warning)]';
  // A vault takes the shape even when it is also a repository — being a vault
  // is the more useful thing to know at a glance, and the colour has already
  // said whether git is watching it. Every combination stays distinguishable:
  // coloured library = tracked vault, coloured branch = repo that is not a
  // vault, neutral folder = plain untracked folder.
  const Icon = isVault ? Library : status ? GitBranch : Folder;
  return <Icon size={11} className={`shrink-0 ${tone}`} aria-hidden />;
}

function monitorTitle(
  path: string,
  status: GitStatus | null | undefined,
  isVault: boolean | undefined,
  temporary: boolean,
): string {
  const kind = isVault ? ' (Obsidian vault)' : '';
  // Said on the chip itself, because "why is this one dotted" is exactly the
  // question a hover is for.
  const held = temporary ? ' — open for this session only, not pinned' : '';
  if (!status) return `${path}${kind}${held} — not a git repo`;
  // (worktree) makes two worktrees of one repo read as distinct monitors.
  return `${path}${kind}${held} — ${status.branch}${status.is_worktree ? ' (worktree)' : ''}, ${
    status.is_clean ? 'clean' : `${status.uncommitted_count} uncommitted`
  }`;
}

/**
 * The workspace bar: one chip per folder, laid out like the Windows taskbar —
 * pinned folders first, then the ones merely open this session, with the
 * folder you are actually in always among them.
 *
 * Backed by config.pinned_workspaces (persistent) and an in-memory temporary
 * list (session-only), which is why the two groups look different at rest: a
 * dotted underline means "this is gone tomorrow".
 *
 * ＋ opens a folder, ▾ reopens a recent one, and both sit OUTSIDE the
 * scrolling track so they cannot scroll away from you.
 */
export function WorkspacePins() {
  const pins = useWorkspaceStore((s) => s.pinnedWorkspaces);
  // Derived OUTSIDE the selector on purpose. temporaryWorkspaces builds a new
  // array every call, and zustand does not memoize selector results — handing
  // React a fresh snapshot on every read is the documented route to
  // "The result of getSnapshot should be cached", i.e. a render loop.
  const rawTemps = useWorkspaceStore((s) => s.tempWorkspaces);
  const temps = useMemo(
    () => temporaryWorkspaces({ pinnedWorkspaces: pins, tempWorkspaces: rawTemps }),
    [pins, rawTemps],
  );
  const pinStatuses = useWorkspaceStore((s) => s.pinStatuses);
  const pinVaults = useWorkspaceStore((s) => s.pinVaults);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const openWorkspaceAndRemember = useWorkspaceStore((s) => s.openWorkspaceAndRemember);
  const removePinnedWorkspace = useWorkspaceStore((s) => s.removePinnedWorkspace);
  const promoteTemporary = useWorkspaceStore((s) => s.promoteTemporary);
  const closeTemporary = useWorkspaceStore((s) => s.closeTemporary);
  const refreshPinStatuses = useWorkspaceStore((s) => s.refreshPinStatuses);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; temporary: boolean } | null>(null);

  // No "Open as Workspace" entry: a plain click on the chip already does that,
  // and a menu whose first item repeats the gesture that opened it teaches the
  // reader nothing. What is left is what a click CANNOT do — hand the folder to
  // the OS, take its path, refresh it, or drop it.
  //
  // The three path actions are the ones both file trees and the git badge
  // already call, with the labels they already use: a pin is a folder, and a
  // folder should answer the same way wherever it is right-clicked. None is
  // gated on git — they work on a plain pinned folder as well as on a repo.
  const menuItems = (path: string, temporary: boolean): ContextMenuItem[] => {
    const shared: ContextMenuItem[] = [
      { label: 'Open folder in system explorer', icon: ExternalLink, action: () => void invoke('reveal_in_explorer', { path }) },
      { label: 'Open in terminal', icon: Terminal, action: () => void invoke('open_in_shell', { path }) },
      { label: 'Copy path', icon: Copy, action: () => void navigator.clipboard.writeText(path) },
      { divider: true, label: '', action: () => {} },
      { label: 'Refresh git state', icon: RefreshCw, action: () => void refreshPinStatuses() },
      { divider: true, label: '', action: () => {} },
    ];
    if (!temporary) {
      return [...shared, { label: 'Unpin', icon: PinOff, danger: true, action: () => removePinnedWorkspace(path) }];
    }
    const items: ContextMenuItem[] = [
      ...shared,
      { label: 'Keep pinned', icon: Pin, action: () => promoteTemporary(path) },
    ];
    // No Close on the folder you are standing in — opening it is what put the
    // chip there, so it would come straight back and the entry would read as
    // broken rather than as refused.
    if (!samePath(path, workspace?.path ?? '')) {
      items.push({ label: 'Close', icon: X, action: () => closeTemporary(path) });
    }
    return items;
  };

  const chip = (path: string, temporary: boolean) => {
    const active = samePath(path, workspace?.path ?? '');
    return (
      <button
        key={path}
        title={monitorTitle(path, pinStatuses[path], pinVaults[path], temporary)}
        // Caught, not `void`ed: a pinned folder can be deleted or unmounted
        // between sweeps, and open_workspace refuses a path that is no longer
        // a directory. The chip stays put and the click is a no-op rather
        // than an unhandled rejection.
        onClick={() => {
          if (active) return;
          void openWorkspaceAndRemember(path).catch((err) => {
            console.error('Could not open workspace:', path, err);
          });
        }}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, path, temporary }); }}
        // pb sits tighter than pt so the accent underline reads as
        // belonging to the label rather than floating under the chip.
        // Weight stays 2px — that is the marker's identity, not spacing.
        className={`flex items-center gap-1.5 px-2 pt-px pb-0.5 text-[12px] whitespace-nowrap cursor-pointer transition-colors border-b-2
          ${active
            // Opaque chip + accent ring, not the muted tint: the header
            // band now wears accent-muted itself, so the old chip would
            // vanish into it. Solid-accent fill was the other option, but
            // accent-on-dark text falls under 4:1 in some themes — an
            // opaque bg-primary chip keeps the app's standard
            // accent-on-primary contrast and still lifts off the band.
            ? 'border-solid border-[var(--color-accent)] text-[var(--color-accent)] font-medium'
            : temporary
              // Dotted, not a second colour: the glyph already spends colour
              // on git state, so permanence gets the one channel left.
              ? 'border-dotted border-[var(--color-border)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              : 'border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border)]'
          }`}
      >
        <StateGlyph status={pinStatuses[path]} isVault={pinVaults[path]} />
        {basename(path)}
      </button>
    );
  };

  return (
    <div className="flex-1 min-w-0 flex items-center gap-1">
      <button
        onClick={() => {
          void chooseFolder('Open a folder').then((chosen) => {
            if (chosen) void openWorkspaceAndRemember(chosen);
          });
        }}
        title="Open a folder — it stays in the bar for this session; right-click it to keep it"
        className="p-1 rounded-[var(--radius-sm)] shrink-0 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
      >
        <Plus size={12} />
      </button>

      {/* Centred by an auto-margined track rather than justify-center.
          Scrollable overflow only extends in the END direction, so a centred
          flex row that outgrows its scroller puts its FIRST chips somewhere
          no scroll can reach. An inner w-max track centres identically while
          there is room and collapses its margins to zero when there is not,
          which leaves the whole row reachable. */}
      <div className="flex-1 min-w-0 overflow-x-auto">
        <div className="w-max mx-auto flex items-center gap-1.5 px-1">
          {pins.map((path) => chip(path, false))}
          {pins.length > 0 && temps.length > 0 && (
            <span className="shrink-0 w-px h-4 mx-1 bg-[var(--color-border)]" aria-hidden />
          )}
          {temps.map((path) => chip(path, true))}
        </div>
      </div>

      <WorkspaceHistory />

      {menu && (
        <UniversalContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.path, menu.temporary)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
