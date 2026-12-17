import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openFileByPath } from './open-file';

// Files handed to the app by Windows: a double-click on an associated file,
// "Open with", or a path on the command line. The backend queues them; this
// opens them. How a file from outside is opened is the app's choice (the
// full app makes it a guest of the open workspace), so the opener can be
// replaced at startup. The default opens it as the document.

let openLaunched: (path: string) => Promise<void> = (path) => openFileByPath(path);

export function setLaunchOpener(open: (path: string) => Promise<void>): void {
  openLaunched = open;
}

/** Drain the backend's pending-open queue (argv + single-instance pushes). */
export async function drainLaunchFiles(): Promise<void> {
  try {
    const paths = await invoke<string[]>('take_launch_files');
    for (const p of paths) await openLaunched(p);
  } catch (err) {
    console.error('Failed to drain launch files:', err);
  }
}

/**
 * Second-launch nudge: the payload is deliberately ignored — the queue is
 * the source of truth, so any event/listener race resolves via draining.
 */
export function initSystemOpenListener(): void {
  void listen('marvelous://open-pending', () => {
    void drainLaunchFiles();
  });
}
