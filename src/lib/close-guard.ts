import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAppStore } from '../stores/appStore';
import { useEditorStore } from '../stores/editorStore';

type CloseTask = () => Promise<void>;
const closeTasks: CloseTask[] = [];

/** Work that must finish before the window goes, such as writing out state
 *  held in memory. Runs on every close request, whether or not the close
 *  guard then asks about unsaved documents. */
export function beforeWindowCloses(task: CloseTask): void {
  closeTasks.push(task);
}

const runCloseTasks = () => Promise.all(closeTasks.map((t) => t().catch((err) => console.error('Close task failed:', err))));

/** Intercept window close over dirty tabs. Module scope, not a React
 * effect — StrictMode would double-register, and onCloseRequested's
 * unlisten resolves asynchronously, so effect cleanup can leak a stale
 * listener whose preventDefault() makes the window permanently
 * uncloseable (Rust defers to JS once ANY close-requested listener
 * exists; there is no native fallback).
 *
 * The handler fails open: on an unexpected error the close proceeds —
 * losing edits beats an unkillable window.
 */
export function initCloseGuard() {
  void getCurrentWindow().onCloseRequested(async (e) => {
    try {
      if (useAppStore.getState().closeGuardOpen) {
        // The modal owns the close flow (save/checkpoint may be in
        // flight) — swallow repeat close requests.
        e.preventDefault();
        return;
      }
      const hasDirty = useEditorStore.getState().tabs.some((t) => t.dirty);
      if (!hasDirty) {
        // The wrapper destroys the window once this returns.
        await runCloseTasks();
        return;
      }
      e.preventDefault();
      void runCloseTasks();
      useAppStore.getState().setCloseGuardOpen(true);
    } catch (err) {
      console.error('Close guard failed open:', err);
    }
  });
}
