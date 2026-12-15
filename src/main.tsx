import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import './index.css';
import { useAppStore } from './stores/appStore';
import { useWorkspaceStore } from './stores/workspaceStore';
import { markConfigHydrated, configHydrated } from './lib/hydration';
import { drainLaunchFiles, initSystemOpenListener } from './lib/open-from-system';
import { initCloseGuard } from './lib/close-guard';
import { initFileWatcher } from './lib/file-watcher';
import { initTreeWatcher } from './lib/tree-watcher';
import { initZoom } from './lib/zoom';
import type { ThemeName } from './lib/types';

// Entry module — editing this file forces a full vite reload (useful when a
// mid-HMR error has crashed the React tree, which has no error boundary).
// Apply the persisted theme before first paint so there's no theme flash.
document.documentElement.dataset.theme = useAppStore.getState().theme;

// Hydrate persisted config (fonts, ligatures, last workspace) in the
// background — the app renders immediately with defaults.
void (async () => {
  try {
    const cfg = await invoke<Record<string, unknown>>('load_config');
    const s = useAppStore.getState();
    if (typeof cfg.theme === 'string') s.setTheme(cfg.theme as ThemeName);
    if (typeof cfg.ui_font === 'string') s.setUiFont(cfg.ui_font);
    if (typeof cfg.editor_font === 'string') s.setEditorFont(cfg.editor_font);
    if (typeof cfg.preview_font === 'string') s.setPreviewFont(cfg.preview_font);
    if (typeof cfg.editor_ligatures === 'boolean') s.setEditorLigatures(cfg.editor_ligatures);
    if (Array.isArray(cfg.favorites)) {
      useWorkspaceStore.getState().setFavorites(cfg.favorites.filter((f): f is string => typeof f === 'string'));
    }
    if (Array.isArray(cfg.pinned_workspaces)) {
      useWorkspaceStore.getState().setPinnedWorkspaces(
        cfg.pinned_workspaces.filter((p): p is string => typeof p === 'string'),
      );
    }
    // Home directory up front, not on first Explorer visit. The Ctrl+K card
    // collapses the workspace path to `~`, and a collapse that depends on
    // whether you happened to open the sidebar renders the same folder two
    // different ways in one session.
    void useWorkspaceStore.getState().loadHomeDir();
    if (Array.isArray(cfg.recent_workspaces)) {
      useWorkspaceStore.getState().setRecentWorkspaces(
        cfg.recent_workspaces.filter((p): p is string => typeof p === 'string'),
      );
    }
    // Before openWorkspace: the save panel must never see an empty map for
    // an already-chosen repo (it would fall back to the default tab).
    {
      const modes: Record<string, 'record' | 'manual'> = {};
      if (cfg.recording_modes && typeof cfg.recording_modes === 'object' && !Array.isArray(cfg.recording_modes)) {
        for (const [root, mode] of Object.entries(cfg.recording_modes as Record<string, unknown>)) {
          if (mode === 'record' || mode === 'manual') modes[root] = mode;
        }
      }
      const last = cfg.last_recording_mode === 'record' || cfg.last_recording_mode === 'manual'
        ? cfg.last_recording_mode : null;
      useWorkspaceStore.getState().setRecordingModes(modes, last);
    }
    if (typeof cfg.last_workspace === 'string' && cfg.last_workspace) {
      await useWorkspaceStore.getState().openWorkspace(cfg.last_workspace);
    }
  } catch (err) {
    console.error('Config hydrate failed:', err);
  } finally {
    // Always release the gate — a failed hydrate must not deadlock
    // system-open handling.
    markConfigHydrated();
  }
})();

// OS-open plumbing (file associations / "Open with"): listener first so the
// nudge window is closed, then drain the argv queue once hydration settles.
// Module scope, not a React effect — StrictMode would double-register.
initSystemOpenListener();
void configHydrated.then(() => drainLaunchFiles());

// The WebView supplies its own context menu — Reload, Back, Inspect — wherever
// nothing handles the event. A desktop application should never present that,
// so it is suppressed globally and the surfaces that deserve a menu render
// their own.
//
// Plain text fields keep theirs: the system menu there carries cut/copy/paste
// AND spellcheck suggestions, which would cost real work to reproduce and are
// what a user expects in a text box. The CodeMirror panes are excluded from
// that carve-out despite being contenteditable — they have their own menu.
window.addEventListener('contextmenu', (e) => {
  const el = e.target as HTMLElement | null;
  if (el?.closest('input, textarea')) return;
  e.preventDefault();
});

// Close interception (dirty-tab guard) — same module-scope rule.
initCloseGuard();

// External-change detection for open tabs (watch set + focus reconcile) —
// same module-scope rule: an App effect would double-count every write.
initFileWatcher();

// The workspace tree follows the disk (tree watcher + focus) — same rule.
initTreeWatcher();

// Per-region zoom (Ctrl+wheel, Ctrl+= / − / 0) — module scope for the same
// reason, and it restores the persisted scales onto the document before paint.
initZoom();

// Repo-monitor refresh wiring (pin-list subscription + focus listener)
// lives in workspaceStore next to refreshPinStatuses — hydration's
// setPinnedWorkspaces triggers it via the subscription.

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
