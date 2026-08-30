import { GitBadge } from '../git/GitBadge';
import { WorkspacePins } from './WorkspacePins';
import { useWorkspaceStore } from '../../stores/workspaceStore';

export function Header() {
  const workspace = useWorkspaceStore((s) => s.workspace);

  // Accent-tinted band: the titlebar's repo-bar toggle wears the same tint in
  // a matching square, so the control and the bar it collapses read as one
  // pair. The token is translucent, so it composites over the titlebar surface
  // correctly in light and dark themes alike.
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-accent-muted)] border-b border-[var(--color-border)] shrink-0">
      <GitBadge />
      {workspace && !workspace.git && (
        <span
          className="self-stretch -my-1.5 -ml-3 px-3 py-1.5 flex items-center text-[10px] bg-[var(--color-bg-primary)] text-[var(--color-text-muted)]"
          title="This folder is not a git repository — version history is unavailable"
        >
          no git
        </span>
      )}
      <WorkspacePins />
    </div>
  );
}
