// Keeps the workspace tree in step with the disk when something other than
// this app creates, renames or deletes files.
//
// An event is only a hint that names may have changed; refreshTree walks and
// decides. Separate from file-watcher, which answers a different question
// about a different set: did the CONTENT of an open tab move.
//
// Module scope, not a React effect, for the reason file-watcher gives.

import { listen } from '@tauri-apps/api/event';
import { useAppStore } from '../stores/appStore';
import { useWorkspaceStore } from '../stores/workspaceStore';

/** One logical change (a temp file renamed into place) arrives as several. */
const DEBOUNCE_MS = 300;

/** Idle time after a walk, as a multiple of how long it took. Keeps a folder
 *  under constant churn from being walked back to back, and scales itself:
 *  a 20ms walk is never held up, a 2s one runs at most every 10s. */
const REST_FACTOR = 4;

let owed = false;
/** Focus owes the whole Explorer; a tree event only speaks for the workspace. */
let owedEverywhere = false;
let running = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let restUntil = 0;

function pump(): void {
  if (!owed || running || timer !== null) return;
  // Ctrl+K holds its selection as a row number, so a file arriving above it
  // would slide a different one under Enter. Picked up again when it closes.
  if (useAppStore.getState().paletteOpen) return;
  timer = setTimeout(() => {
    timer = null;
    void run();
  }, Math.max(DEBOUNCE_MS, restUntil - performance.now()));
}

async function run(): Promise<void> {
  if (useAppStore.getState().paletteOpen) return;
  const everywhere = owedEverywhere;
  owed = owedEverywhere = false;
  running = true;
  const started = performance.now();
  try {
    const ws = useWorkspaceStore.getState();
    // The Explorer has no watcher of its own (it spans whole drives), so it
    // catches up here: live inside the workspace, on focus everywhere else.
    // Re-reading every expanded folder on each event would let one huge folder
    // outside the workspace slow down every refresh of the tree.
    if (ws.sidebarMode === 'explorer') ws.refreshExplorer(everywhere ? undefined : ws.workspace?.path);
    await ws.refreshTree();
  } finally {
    const now = performance.now();
    restUntil = now + (now - started) * REST_FACTOR;
    running = false;
    // Anything that landed during the walk asked again while we were busy.
    pump();
  }
}

function request(): void {
  owed = true;
  pump();
}

export function initTreeWatcher(): void {
  void listen('marvelous://tree-changed', request);

  // Not redundant with the event: the OS watcher drops bursts silently (see
  // watch_workspace), and nothing else would ever notice.
  window.addEventListener('focus', () => {
    owedEverywhere = true;
    request();
  });

  useAppStore.subscribe((s, prev) => {
    if (prev.paletteOpen && !s.paletteOpen) pump();
  });
}
