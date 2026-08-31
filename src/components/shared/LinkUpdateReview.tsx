import { useEffect, useMemo, useState } from 'react';
import { Link2 } from 'lucide-react';
import { useLinkUpdateStore } from '../../stores/linkUpdateStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { applyLinkUpdate, type LinkUpdateResult } from '../../lib/link-update';
import { resolveRecordingMode } from '../../lib/recording';

/**
 * Which of the notes pointing at a just-renamed file should follow it.
 *
 * Shown AFTER the rename, because the new name is what the links are being
 * pointed at. Dismissing it leaves them broken — which is what the app did
 * before this existed, and what the rename dialog warns about beforehand.
 *
 * Follows CloseGuard's shape without being built on it, for the reason
 * AppDialog's header already records: that component's two exits both destroy
 * the window, so nothing layered on it can simply close.
 */
export function LinkUpdateReview() {
  const plan = useLinkUpdateStore((s) => s.plan);
  // Keyed on the subject so a second rename gets fresh selection state rather
  // than inheriting the last one's.
  return plan ? <LinkUpdateReviewModal key={plan.oldPath} /> : null;
}

function LinkUpdateReviewModal() {
  const plan = useLinkUpdateStore((s) => s.plan)!;
  const newStem = useLinkUpdateStore((s) => s.newStem);
  const close = useLinkUpdateStore((s) => s.close);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const recordingModes = useWorkspaceStore((s) => s.recordingModes);
  const lastRecordingMode = useWorkspaceStore((s) => s.lastRecordingMode);

  // Prose links start ticked; quoted ones do not. A `[[note]]` shown as an
  // example is usually meant to stay put — but that is the reader's call, so
  // it is offered rather than decided.
  const [chosen, setChosen] = useState<Set<string>>(
    () => new Set(plan.files.filter((f) => f.refs.length > 0).map((f) => f.path)),
  );
  const [chosenCode, setChosenCode] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<LinkUpdateResult | null>(null);

  const repoRoot = workspace?.git?.repo_root;
  const recording = repoRoot
    ? resolveRecordingMode(repoRoot, recordingModes, lastRecordingMode) === 'record'
    : false;

  const choices = useMemo(
    () =>
      plan.files.map((file) => ({
        file,
        links: chosen.has(file.path),
        codeLinks: chosenCode.has(file.path),
      })),
    [plan.files, chosen, chosenCode],
  );
  const linkCount = choices.reduce(
    (n, c) => n + (c.links ? c.file.refs.length : 0) + (c.codeLinks ? c.file.codeRefs.length : 0),
    0,
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, close]);

  const toggler =
    (set: typeof setChosen) =>
    (path: string) =>
      set((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
  const toggle = toggler(setChosen);
  const toggleCode = toggler(setChosenCode);

  const run = async () => {
    if (busy || linkCount === 0) return;
    setBusy(true);
    const outcome = await applyLinkUpdate(plan, choices, newStem);
    // Anything skipped has to be said out loud — the whole point of the
    // review is that nothing changes without the operator seeing it.
    if (outcome.skipped.length > 0) {
      setResult(outcome);
      setBusy(false);
    } else {
      close();
    }
  };

  const buttonBase =
    'px-3 py-1.5 text-[12px] rounded-[var(--radius-md)] cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-default';

  return (
    <div
      className="fixed inset-0 bg-[var(--color-bg-overlay,rgba(0,0,0,0.5))] z-[210] flex items-center justify-center"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close();
      }}
    >
      <div className="bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-lg)] w-[460px] max-w-[90%] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--color-border)]">
          <Link2 size={16} className="text-[var(--color-accent)]" />
          <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Update links
          </span>
        </div>

        {result ? (
          <div className="px-4 py-3 flex flex-col gap-2">
            <p className="text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
              {result.updated === 0
                ? 'Nothing was updated.'
                : `Updated ${result.updated} ${result.updated === 1 ? 'link' : 'links'} in ${result.files} ${result.files === 1 ? 'note' : 'notes'}.`}
            </p>
            <ul className="flex flex-col gap-1 max-h-[160px] overflow-y-auto">
              {result.skipped.map((s) => (
                <li key={s.title} className="text-[11px] text-[var(--color-warning)]">
                  <span className="text-[var(--color-text-primary)]">{s.title}</span> — {s.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="px-4 py-3 flex flex-col gap-3">
            <p className="text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
              {plan.totalRefs} {plan.totalRefs === 1 ? 'link' : 'links'} in {plan.files.length}{' '}
              {plan.files.length === 1 ? 'note' : 'notes'} still point at the old name. Choose
              which should follow it to <span className="text-[var(--color-text-primary)]">{newStem}</span>.
            </p>

            <ul className="flex flex-col gap-1.5 max-h-[220px] overflow-y-auto">
              {plan.files.map((f) => (
                <li key={f.path} className="flex flex-col gap-1">
                  {f.refs.length > 0 && (
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={chosen.has(f.path)}
                        onChange={() => toggle(f.path)}
                        disabled={busy}
                        className="mt-0.5 accent-[var(--color-accent)] cursor-pointer"
                      />
                      <span className="min-w-0 flex flex-col">
                        <span className="text-[12px] text-[var(--color-text-primary)] truncate" title={f.path}>
                          {f.title}
                          <span className="ml-1.5 text-[10px] text-[var(--color-text-secondary)]">
                            {f.refs.length === 1 ? '1 link' : `${f.refs.length} links`}
                          </span>
                          {f.tab === 'dirty' && (
                            <span className="ml-1.5 text-[10px] text-[var(--color-warning)]">
                              unsaved changes
                            </span>
                          )}
                        </span>
                        <span
                          className="text-[10px] text-[var(--color-text-secondary)] truncate"
                          title={f.refs[0]?.context}
                        >
                          {f.refs[0]?.context}
                        </span>
                      </span>
                    </label>
                  )}

                  {/* Quoted links, offered rather than decided. Indented under
                      the note when it also has ordinary ones, so the default
                      reads as "this note, minus its examples". */}
                  {f.codeRefs.length > 0 && (
                    <label
                      className={`flex items-start gap-2 cursor-pointer ${f.refs.length > 0 ? 'pl-5' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={chosenCode.has(f.path)}
                        onChange={() => toggleCode(f.path)}
                        disabled={busy}
                        className="mt-0.5 accent-[var(--color-accent)] cursor-pointer"
                      />
                      <span className="min-w-0 flex flex-col">
                        <span className="text-[12px] truncate" title={f.path}>
                          {f.refs.length === 0 && (
                            <span className="text-[var(--color-text-primary)]">{f.title} </span>
                          )}
                          <span className="text-[10px] text-[var(--color-text-secondary)]">
                            {f.codeRefs.length === 1 ? '1 link' : `${f.codeRefs.length} links`} in
                            code — usually an example, left alone unless you say otherwise
                          </span>
                        </span>
                        <span
                          className="text-[10px] text-[var(--color-text-secondary)] truncate font-mono"
                          title={f.codeRefs[0]?.context}
                        >
                          {f.codeRefs[0]?.context}
                        </span>
                      </span>
                    </label>
                  )}
                </li>
              ))}
            </ul>

            {!recording && (
              <p className="text-[10px] text-[var(--color-text-secondary)]">
                This cannot be undone — versioning isn't recording for this folder.
              </p>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 px-4 py-2.5 bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
          {result ? (
            <button
              onClick={close}
              className={`${buttonBase} bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] text-white`}
            >
              Done
            </button>
          ) : (
            <>
              <button
                onClick={close}
                disabled={busy}
                className={`${buttonBase} text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]`}
              >
                Leave them
              </button>
              <button
                onClick={() => void run()}
                disabled={busy || linkCount === 0}
                className={`${buttonBase} bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] text-white`}
              >
                {busy
                  ? 'Updating…'
                  : `Update ${linkCount} ${linkCount === 1 ? 'link' : 'links'}`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
