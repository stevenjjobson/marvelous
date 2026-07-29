import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { configHydrated } from './hydration';
import { openFileByPath } from './open-file';
import { useWorkspaceStore } from '../stores/workspaceStore';

const dirname = (p: string) => p.slice(0, Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')));

/**
 * Open a file handed to us by the OS (file association / "Open with"): the
 * document is a GUEST — it opens as a tab and gets revealed in the Explorer
 * sidebar, but the active workspace, its git bar, and last_workspace stay
 * untouched (operator ruling 2026-07-29). Only when NO workspace is open
 * does the file's parent become the workspace (the editor area renders
 * inside a workspace). Ordering is load-bearing in that case: openWorkspace
 * clears selectedFilePath, so the switch must complete before openFileByPath.
 */
export async function openFromSystem(path: string): Promise<void> {
  await configHydrated;
  const ws = useWorkspaceStore.getState();
  const parent = dirname(path);
  if (!ws.workspace) await ws.openWorkspaceAndRemember(parent);
  await openFileByPath(path);
  useWorkspaceStore.getState().setSidebarMode('explorer');
  await useWorkspaceStore.getState().expandExplorerTo(parent);
}

/** Drain the backend's pending-open queue (argv + single-instance pushes). */
export async function drainLaunchFiles(): Promise<void> {
  try {
    const paths = await invoke<string[]>('take_launch_files');
    for (const p of paths) await openFromSystem(p);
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
