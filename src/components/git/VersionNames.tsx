import { Bookmark } from 'lucide-react';
import type { HistoryGroup } from '../../lib/history-view';

/** The names given to any version in a group, so folding never hides one. */
export function VersionNames({ group, size }: { group: HistoryGroup; size: number }) {
  const names = group.flatMap((v) => v.names);
  if (names.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 mt-0.5 text-[var(--color-accent)]" style={{ fontSize: size }}>
      {names.map((name, i) => (
        <span key={i} className="flex items-center gap-1 min-w-0" title={name}>
          <Bookmark size={size} className="shrink-0" />
          <span className="truncate">{name}</span>
        </span>
      ))}
    </div>
  );
}
