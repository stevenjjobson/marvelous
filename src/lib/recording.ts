import type { RecordingMode } from './types';

/**
 * The mode a save would use for `repoRoot` RIGHT NOW.
 *
 * Absent key = never chosen for this repo, so it falls through to the mode
 * last saved-with anywhere, then to 'record'. That fallback chain is what the
 * save panel's default tab has always done; it lives here so the git badge and
 * the folder menu resolve it identically. Three copies of `?? ?? 'record'`
 * would eventually disagree, and a UI that says "recording" while a save does
 * something else is worse than no indicator at all.
 *
 * Pure on purpose — callers pass the slices they already subscribe to, so a
 * mode change re-renders them.
 */
export function resolveRecordingMode(
  repoRoot: string,
  modes: Record<string, RecordingMode>,
  lastUsed: RecordingMode | null,
): RecordingMode {
  return modes[repoRoot] ?? lastUsed ?? 'record';
}
