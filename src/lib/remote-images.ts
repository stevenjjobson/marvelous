// Remote images load when the reader asks for them, not before.
//
// behaviour.md's cross-cutting rules say this app makes no network calls — the
// only background work is the post-save auto-commit. Images were an unnoticed
// exception, and the worse half of it was invisible: the live view's
// prewarmImages pass fetched every remote image in the document AHEAD of the
// viewport, so opening a note quietly contacted every host it mentioned,
// including for images the reader never scrolled to. Opening someone else's
// markdown should not announce that you opened it.
//
// The gate is HERE rather than in the Content-Security-Policy because a CSP is
// static for the life of the document: a policy strict enough to stop the
// automatic fetch would equally stop the one the reader asked for, and there
// is no way to relax it per-image afterwards. So `img-src` permits http(s) and
// this module decides when a URL is actually reached for. The alternative —
// blocking in policy and fetching through a Rust command — would put an HTTP
// client in as a direct dependency of an app documented as having none.

/** http(s) only. `data:` and `blob:` carry their own bytes and reach nothing,
 *  and a local path is resolved over IPC by read_image_data_url, so neither is
 *  a network call and neither is gated. */
export function isRemoteImage(url: string): boolean {
  return /^https?:/i.test(url);
}

// Module scope, not component or widget state, and that is load-bearing:
// CodeMirror destroys and rebuilds widgets constantly as they leave and
// re-enter the viewport, so anything held per-widget would re-gate an image
// every time it scrolled past. Being module-wide also means approving an image
// in the live view approves it in the preview pane — the reader consented to
// the image, not to one rendering of it.
//
// Session-lifetime by design. It is not persisted: consent to fetch from a
// host is a decision about right now, and a document reopened next week
// deserves to be asked again.
const approved = new Set<string>();

export function isApproved(url: string): boolean {
  return approved.has(url);
}

export function approveRemoteImage(url: string): void {
  approved.add(url);
}

/** True when a URL must be held back — remote and not yet asked for. The one
 *  predicate both render paths branch on, so they cannot disagree about what
 *  counts as blocked. */
export function isBlocked(url: string): boolean {
  return isRemoteImage(url) && !approved.has(url);
}

/** Host alone, for the placeholder label. The host is the part that matters —
 *  it names who would be contacted — and a full URL is usually too long to
 *  read inline. Falls back to the raw string if it will not parse. */
export function imageHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
