import { WorkspacePins } from './WorkspacePins';

export function Header() {
  // Accent-tinted band: the titlebar's repo-bar toggle wears the same tint in
  // a matching square, so the control and the bar it collapses read as one
  // pair. The token is translucent, so it composites over the titlebar surface
  // correctly in light and dark themes alike.
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-accent-muted)] border-b border-[var(--color-border)] shrink-0">
      <WorkspacePins />
    </div>
  );
}
