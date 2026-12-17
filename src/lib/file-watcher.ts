// Detection half of the externally-modified banner: watches the open-tab set
// and decides, BY CONTENT, whether a filesystem event is worth showing.
//
// The Rust side reports "something touched this path" and nothing more. That
// is on purpose — on a folder managed by a background tool, most events
// rewrite derived layers with the human body unchanged, and a detector that
// trusted the event would raise the banner constantly. Here is where an event
// becomes a change, or doesn't.
//
// Module scope, not a React effect — StrictMode would double-register the
// listener and double-count every write. Mirrors the pin-monitor wiring in
// workspaceStore.

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEditorStore } from '../stores/editorStore';
import { cleanForDiff, countLineChanges } from './diff';
import { cleanOnLoad } from './content-filters';
import type { EditorTab } from './types';

/** Editors write in several syscalls; one logical save arrives as a burst. */
const DEBOUNCE_MS = 250;

/** Viewer tabs (pdf/html) carry no text and must never reach read_file. */
const watchable = (tabs: EditorTab[]) => tabs.filter((t) => !t.viewerKind);

const keyOf = (tabs: EditorTab[]) =>
  watchable(tabs)
    .map((t) => t.path)
    .sort()
    .join('\n');

/**
 * Read disk and raise the banner only if the human content actually moved.
 *
 * The comparison runs through cleanForDiff, NOT bare cleanOnLoad: the
 * latter deliberately leaves line endings alone, so a rewriting tool whose
 * EOL differs from the baseline's would trip a byte-exact compare on an
 * identical body — and then render as "+0 −0", since countLineChanges does
 * normalize. Comparison only; nothing here is ever written back, so a CRLF
 * file's bytes stay as they are.
 */
async function checkPath(path: string): Promise<void> {
  const tab = useEditorStore.getState().tabs.find((t) => t.path === path);
  if (!tab || tab.viewerKind || tab.diskContent === undefined) return;

  let fresh: string;
  try {
    fresh = cleanOnLoad(await invoke<string>('read_file', { path }));
  } catch {
    // Deleted or unreadable mid-flight. Not a change worth reporting, and
    // never a reason to break the editor.
    return;
  }

  if (cleanForDiff(fresh) === cleanForDiff(tab.diskContent)) return;
  // Already showing exactly this disk state — nothing new to say.
  if (fresh === tab.pendingDiskContent) return;

  // Baseline vs disk, NOT disk vs buffer: on a dirty tab the buffer holds the
  // user's own unsaved edits, and counting those as the other tool's change
  // would misreport the one case where the banner matters most.
  const stat = countLineChanges(tab.diskContent, fresh);
  useEditorStore.getState().markExternallyModified(path, stat, fresh);
}

/**
 * Re-check every watched tab.
 *
 * Event delivery alone has two permanent holes: the gap between capturing the
 * baseline at open and the watcher arming, and the window while the watch set
 * is rebuilt. Nothing else ever re-compares, so a write landing in either is
 * invisible forever. Running this on window focus also answers the common
 * case head-on — the user was in another window while a tool wrote, and has
 * just come back.
 */
async function reconcile(): Promise<void> {
  for (const tab of watchable(useEditorStore.getState().tabs)) {
    await checkPath(tab.path);
  }
}

/** Last watch set installed, as a comparable key. */
let lastKey = '';

async function syncWatchSet(): Promise<void> {
  const tabs = useEditorStore.getState().tabs;
  const key = keyOf(tabs);
  if (key === lastKey) return;
  lastKey = key;

  try {
    await invoke('watch_files', { paths: watchable(tabs).map((t) => t.path) });
  } catch (err) {
    console.error('watch_files failed:', err);
    return;
  }
  // Covers whatever landed before this watch set was armed.
  void reconcile();
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function schedule(path: string): void {
  const existing = timers.get(path);
  if (existing) clearTimeout(existing);
  timers.set(
    path,
    setTimeout(() => {
      timers.delete(path);
      void checkPath(path);
    }, DEBOUNCE_MS),
  );
}

export function initFileWatcher(): void {
  void listen<{ path: string }>('marvelous://file-changed', (e) => {
    schedule(e.payload.path);
  });

  // Zustand's subscribe (no selector) fires on EVERY set, and
  // updateTabContent rebuilds the tabs array per keystroke — the key guard
  // inside syncWatchSet is what keeps the native watcher from being torn
  // down and rebuilt as the user types.
  useEditorStore.subscribe(() => {
    void syncWatchSet();
  });

  window.addEventListener('focus', () => {
    void reconcile();
  });

  void syncWatchSet();
}
