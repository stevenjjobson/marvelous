import { useEffect, useRef } from 'react';
import { type LucideIcon } from 'lucide-react';

export interface ContextMenuItem {
  label: string;
  icon?: LucideIcon;
  action: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** When set, disabled items show greyed out with this tooltip instead of being hidden. */
  disabledReason?: string;
  divider?: boolean;
}

interface UniversalContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function UniversalContextMenu({ x, y, items, onClose }: UniversalContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    // Also close on Escape
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', keyHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', keyHandler);
    };
  }, [onClose]);

  // Hide disabled items without a reason (unshipped stubs). Show disabled
  // items that have a disabledReason (greyed out with tooltip explanation).
  const visible = items.filter((it) => !it.disabled || it.disabledReason);
  const trimmed: ContextMenuItem[] = [];
  for (const it of visible) {
    if (it.divider) {
      if (trimmed.length === 0 || trimmed[trimmed.length - 1].divider) continue;
      trimmed.push(it);
    } else {
      trimmed.push(it);
    }
  }
  while (trimmed.length && trimmed[trimmed.length - 1].divider) trimmed.pop();

  // Adjust position to stay within viewport
  const adjustedX = Math.min(x, window.innerWidth - 200);
  const adjustedY = Math.min(y, window.innerHeight - trimmed.length * 32 - 16);

  return (
    <div
      ref={ref}
      style={{ left: adjustedX, top: adjustedY }}
      className="fixed z-[100] bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-md)] shadow-lg py-1 min-w-[180px]"
    >
      {trimmed.map((item, i) => {
        if (item.divider) {
          return <div key={i} className="my-1 border-t border-[var(--color-border)]" />;
        }
        const Icon = item.icon;
        return (
          <button
            key={i}
            onClick={() => {
              if (!item.disabled) {
                item.action();
                onClose();
              }
            }}
            disabled={item.disabled}
            title={item.disabled ? item.disabledReason : undefined}
            className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs transition-colors
              ${item.danger
                ? 'text-[var(--color-error)] hover:bg-[var(--color-error)]/10 cursor-pointer'
                : item.disabled
                  ? 'text-[var(--color-text-muted)] opacity-40 cursor-not-allowed'
                  : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer'
              }`}
          >
            {Icon && <Icon size={13} />}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
