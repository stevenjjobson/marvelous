import { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useDialogStore } from '../../stores/dialogStore';

/**
 * The single dialog surface — mounted once, driven by dialogStore.
 *
 * Deliberately NOT built on CloseGuard, which looks like a confirmation but
 * is not reusable as one: both of its exits destroy the window, so anything
 * layered on it would offer to save every dirty tab and then quit the app.
 * This one is scoped to its subject and closes when it is done.
 */
export function AppDialog() {
  const request = useDialogStore((s) => s.request);
  const close = useDialogStore((s) => s.close);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  // Reset per request rather than per mount — the component stays mounted.
  useEffect(() => {
    if (!request) return;
    setValue(request.initialValue ?? '');
    setError(null);
    setBusy(false);
    setDetail(null);
    if (!request.detail) return;
    // Ignore a resolution that lands after the dialog moved on — the scan
    // outlives a quick cancel-and-reopen.
    let live = true;
    void request.detail().then((d) => { if (live) setDetail(d); }).catch(() => {});
    return () => { live = false; };
  }, [request]);

  // Select the name but not its extension: renaming "notes.md" almost always
  // means changing "notes".
  useEffect(() => {
    if (!request || request.kind !== 'input') return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const initial = request.initialValue ?? '';
    const dot = initial.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [request]);

  // A question takes the keyboard, or Esc and Enter would go to the editor
  // behind it. Not a destructive one: Enter must not be one key from a delete.
  useEffect(() => {
    if (request?.kind === 'confirm' && !request.danger) confirmRef.current?.focus();
  }, [request]);

  if (!request) return null;

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await request.onConfirm(value.trim());
      close();
    } catch (err) {
      // The backend's refusals are written as prose for exactly this spot.
      setError(String(err));
    } finally {
      // After a success too: the next question starts with this button, and a
      // button still disabled cannot take the keyboard.
      setBusy(false);
    }
  };

  const disabled = busy || (request.kind === 'input' && value.trim().length === 0);
  const cancel = () => { request.onCancel?.(); close(); };

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) cancel(); }}
    >
      <div
        className="w-[380px] max-w-[90vw] bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-lg)] shadow-2xl overflow-hidden"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) { e.preventDefault(); cancel(); }
          // On a button, Enter already presses that button.
          if (e.key === 'Enter' && !disabled && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); void submit(); }
        }}
      >
        <div className="px-4 pt-3.5 pb-3 flex flex-col gap-2">
          <div className="flex items-start gap-2">
            {request.danger && (
              <AlertTriangle size={14} className="shrink-0 mt-0.5 text-[var(--color-error)]" />
            )}
            <div className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              {request.title}
            </div>
          </div>
          {request.message && (
            <p className="text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
              {request.message}
            </p>
          )}
          {request.kind === 'input' && (
            <input
              ref={inputRef}
              value={value}
              onChange={(e) => { setValue(e.target.value); setError(null); }}
              spellCheck={false}
              className="w-full px-2 py-1.5 text-[12px] rounded-[var(--radius-sm)] bg-[var(--color-bg-input)] text-[var(--color-text-primary)] border border-[var(--color-border)] focus:border-[var(--color-border-focus)] focus:outline-none"
            />
          )}
          {detail && (
            <p className="text-[11px] leading-relaxed text-[var(--color-warning)]">{detail}</p>
          )}
          {error && (
            <p className="text-[11px] leading-relaxed text-[var(--color-error)]">{error}</p>
          )}
        </div>
        <div className="flex justify-end gap-2 px-4 py-2.5 bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
          <button
            onClick={cancel}
            disabled={busy}
            className="px-2.5 py-1 text-[11px] rounded-[var(--radius-sm)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          {request.alternative && (
            <button
              onClick={() => { request.alternative?.onChoose(); close(); }}
              disabled={busy}
              className="px-2.5 py-1 text-[11px] rounded-[var(--radius-sm)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors disabled:opacity-50"
            >
              {request.alternative.label}
            </button>
          )}
          <button
            ref={confirmRef}
            onClick={() => void submit()}
            disabled={disabled}
            className={`px-2.5 py-1 text-[11px] rounded-[var(--radius-sm)] text-white cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed
              ${request.danger
                ? 'bg-[var(--color-error)] hover:opacity-90'
                : 'bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)]'
              }`}
          >
            {busy ? 'Working…' : request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
