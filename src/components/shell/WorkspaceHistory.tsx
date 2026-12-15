import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { basename, collapseHome, dirname, samePath } from '../../lib/path';

/**
 * Recently opened folders, at the far right of the workspace bar.
 *
 * Text only, deliberately: a git glyph per row would mean one repo probe per
 * entry every time the popover opens. The bar is a monitor and earns that on
 * focus; this is a go-there list.
 *
 * Rows carry no availability check either. Discovering that a folder is gone
 * costs a filesystem probe per row on every open, to catch a case that is
 * rare and self-announcing — so the row finds out when you click it, says so,
 * and offers to drop itself.
 *
 * Follows KeyboardShortcuts (shell/StatusBar) for the outside-click and
 * Escape handling rather than inventing a second popover idiom.
 */
export function WorkspaceHistory() {
  const recents = useWorkspaceStore((s) => s.recentWorkspaces);
  const pinned = useWorkspaceStore((s) => s.pinnedWorkspaces);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const homeDir = useWorkspaceStore((s) => s.homeDir);
  const openWorkspaceAndRemember = useWorkspaceStore((s) => s.openWorkspaceAndRemember);
  const removeRecent = useWorkspaceStore((s) => s.removeRecent);

  const [open, setOpen] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  // Where you already are, and anything wearing a pinned chip a few pixels to
  // the left, are not history — they are the present.
  const rows = recents.filter(
    (p) => !samePath(p, workspace?.path ?? '') && !pinned.some((q) => samePath(q, p)),
  );

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Nothing to drop down. The control disappears rather than opening onto an
  // empty panel — an affordance that can only disappoint is worse than none.
  if (rows.length === 0) return null;

  const openRow = async (path: string) => {
    if (missing.includes(path)) {
      removeRecent(path);
      setMissing((m) => m.filter((p) => p !== path));
      return;
    }
    try {
      await openWorkspaceAndRemember(path);
      setOpen(false);
    } catch {
      // open_workspace refuses a path that is no longer a directory. Say so
      // on the row rather than throwing into the void, and let the next click
      // be the one that clears it.
      setMissing((m) => [...m, path]);
    }
  };

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Recently opened folders"
        className={`p-1 rounded-[var(--radius-sm)] cursor-pointer transition-colors
          ${open
            ? 'bg-[var(--color-bg-active)] text-[var(--color-accent)]'
            : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]'
          }`}
      >
        <ChevronDown size={12} />
      </button>
      {open && (
        <div data-popup className="absolute top-full right-0 mt-1.5 z-30 w-[320px] py-1 flex flex-col bg-[var(--color-bg-secondary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-xl">
          <span className="px-3 py-1 text-[9px] uppercase tracking-wider text-[var(--color-text-muted)] font-medium">
            Recent folders
          </span>
          {rows.map((path) => {
            const gone = missing.includes(path);
            return (
              <button
                key={path}
                onClick={() => void openRow(path)}
                title={gone ? `${path} — no longer there. Click again to remove it.` : path}
                className={`flex items-baseline gap-2 px-3 py-1 text-left cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)]
                  ${gone ? 'opacity-50' : ''}`}
              >
                <span className="text-[12px] text-[var(--color-text-primary)] truncate shrink-0 max-w-[45%]">
                  {basename(path)}
                </span>
                <span className="text-[10px] text-[var(--color-text-muted)] truncate">
                  {gone ? 'no longer there — click to remove' : collapseHome(dirname(path), homeDir)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
