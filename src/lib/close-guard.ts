import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAppStore } from '../stores/appStore';
import { useEditorStore } from '../stores/editorStore';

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
  void getCurrentWindow().onCloseRequested((e) => {
    try {
      if (useAppStore.getState().closeGuardOpen) {
        // The modal owns the close flow (save/checkpoint may be in
        // flight) — swallow repeat close requests.
        e.preventDefault();
        return;
      }
      const hasDirty = useEditorStore.getState().tabs.some((t) => t.dirty);
      if (!hasDirty) return; // wrapper destroys — unchanged behavior
      e.preventDefault();
      useAppStore.getState().setCloseGuardOpen(true);
    } catch (err) {
      console.error('Close guard failed open:', err);
    }
  });
}
