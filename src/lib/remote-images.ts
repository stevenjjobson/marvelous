// Pictures on the web load with the document, unless the reader has turned that
// off (`webPictures`, in the toolbar's view menu). Loading one tells its host
// that the document was opened, so with it off each waits behind a button that
// names the host.
//
// This is decided HERE rather than in the Content-Security-Policy because a CSP
// is static for the life of the document: a policy that stopped the automatic
// fetch would equally stop the one the reader asked for. So `img-src` permits
// https and this module decides when a URL is actually reached for.

import { useAppStore } from '../stores/appStore';

/** http(s), and an address that begins with two slashes, which the web engine
 *  takes for one. `data:` and `blob:` carry their own bytes and reach nothing,
 *  and a local path is resolved over IPC by read_image_data_url, so neither is
 *  a network call and neither ever waits. */
export function isRemoteImage(url: string): boolean {
  return /^(https?:|[\\/]{2})/i.test(url);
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

export function approveRemoteImage(url: string): void {
  approved.add(url);
}

/** Origins a picture may come from over plain http. None by default; an app
 *  that adds one must name it in its page policy too, or the picture is
 *  refused there anyway. */
const PLAIN_HTTP: string[] = [];

export function allowPlainHttpImages(origin: string): void {
  if (!PLAIN_HTTP.includes(origin)) PLAIN_HTTP.push(origin);
}

/** Where to fetch it from. Always https: the page's own policy (index.html)
 *  lets no picture come over plain http, and says why. Except from an origin
 *  allowed above, which serves nothing over https. */
export function imageSource(url: string): string {
  if (!isRemoteImage(url)) return url;
  try {
    const at = new URL(url, 'https://none.invalid');
    if (PLAIN_HTTP.includes(at.origin)) return url;
    at.protocol = 'https:';
    return at.href;
  } catch {
    return url;
  }
}

/** True when a URL must be held back — remote, not loaded by itself, and not
 *  yet asked for. The one
 *  predicate both render paths branch on, so they cannot disagree about what
 *  counts as blocked. */
export function isBlocked(url: string): boolean {
  return isRemoteImage(url) && !useAppStore.getState().webPictures && !approved.has(url);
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
