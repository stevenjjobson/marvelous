// Telling the app that a document was opened.
//
// Opening a file is shared code (open-file.ts); what else should happen when
// one opens depends on the app. The viewer remembers it among recent files;
// the full app does more of its own. Each app
// listens here instead of open-file.ts knowing about either.

type Listener = (path: string) => void;

const listeners = new Set<Listener>();

/** Run `fn` every time a document opens. Returns a function that stops it. */
export function onDocumentOpened(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function documentOpened(path: string): void {
  for (const fn of listeners) {
    try {
      fn(path);
    } catch (err) {
      console.error('A document-opened listener failed:', err);
    }
  }
}
