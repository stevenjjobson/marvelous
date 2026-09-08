// Opening the Ctrl+K palette, in one place.
//
// Two surfaces bind the key — CodeMirror at highest precedence, and the window
// for everywhere the editor cannot reach (preview mode, the sidebar, the tab
// strip) — and they must not disagree about when the palette is available.

import { useAppStore } from '../stores/appStore';
import { useWorkspaceStore } from '../stores/workspaceStore';

export function togglePalette(): void {
  // Nothing to search without a workspace, and the palette offers no way to
  // open one from inside itself.
  if (!useWorkspaceStore.getState().workspace) return;
  const app = useAppStore.getState();
  // The keyboard always opens on the landing state. Resuming a search is a
  // deliberate click on the term itself, not something Ctrl+K does to you.
  app.setPaletteSeed(null);
  app.setPaletteOpen(!app.paletteOpen);
}

/** Open the palette already holding `seed`, selected so typing replaces it —
 *  the status bar's last-search button. */
export function openPaletteWith(seed: string): void {
  if (!useWorkspaceStore.getState().workspace) return;
  const app = useAppStore.getState();
  app.setPaletteSeed(seed);
  app.setPaletteOpen(true);
}
