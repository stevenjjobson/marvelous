import { useEffect, useRef, useState } from 'react';

/** Give something a name where it stands. Enter or a click elsewhere keeps it,
 *  Escape does not. */
export function NameField({ initial, placeholder, onDone }: {
  initial: string;
  placeholder: string;
  onDone: (name: string | null) => void;
}) {
  const [name, setName] = useState(initial);
  // Escape and Enter both take the field away, and its blur follows.
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  const ref = useRef<HTMLInputElement>(null);
  // Not autoFocus, which would scroll a surface that only ever pans.
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      value={name}
      placeholder={placeholder}
      maxLength={60}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => finish(name)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(name);
        if (e.key === 'Escape') finish(null);
      }}
      className="flex-1 min-w-0 px-1.5 py-0.5 text-[12px] rounded-[var(--radius-sm)] bg-[var(--color-bg-input)] text-[var(--color-text-primary)] border border-[var(--color-border-focus)] outline-none"
    />
  );
}
