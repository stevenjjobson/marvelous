// The viewer's entry: one document per window. (The full app starts from
// src/full/main.tsx.)
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import './index.css';
import { ViewerApp } from './viewer/ViewerApp';
import { registerViewer } from './viewer/one-document';
import { useAppStore } from './stores/appStore';
import { applyLookConfig } from './lib/config';
import { markConfigHydrated, configHydrated } from './lib/hydration';
import { drainLaunchFiles } from './lib/open-from-system';
import { initCloseGuard } from './lib/close-guard';
import { initDesktopWindow } from './lib/desktop-window';
import { initFileWatcher } from './lib/file-watcher';
import { initZoom } from './lib/zoom';
import { initObjects } from './lib/object-view';

registerViewer();

// The saved theme before first paint, so the window does not flash.
document.documentElement.dataset.theme = useAppStore.getState().theme;

// Fonts and the rest of the look load in the background; the window renders
// at once with defaults.
void (async () => {
  try {
    applyLookConfig(await invoke<Record<string, unknown>>('load_config'));
  } catch (err) {
    console.error('Config hydrate failed:', err);
  } finally {
    markConfigHydrated();
  }
})();

// The file Windows started this window for, once the look has loaded. Each
// file gets its own window, so there is no second launch to listen for.
void configHydrated.then(() => drainLaunchFiles());

// Module scope, not React effects: StrictMode would register each twice.
initDesktopWindow();
initCloseGuard();
initFileWatcher();
initZoom();
initObjects();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewerApp />
  </StrictMode>,
);
