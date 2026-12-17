import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { useAppStore } from '../stores/appStore';
import type { ThemeName } from './types';

/** Apply the look saved in config.json: theme, fonts and ligatures. */
export function applyLookConfig(cfg: Record<string, unknown>): void {
  const s = useAppStore.getState();
  if (typeof cfg.theme === 'string') s.setTheme(cfg.theme as ThemeName);
  if (typeof cfg.ui_font === 'string') s.setUiFont(cfg.ui_font);
  if (typeof cfg.editor_font === 'string') s.setEditorFont(cfg.editor_font);
  if (typeof cfg.preview_font === 'string') s.setPreviewFont(cfg.preview_font);
  if (typeof cfg.editor_ligatures === 'boolean') s.setEditorLigatures(cfg.editor_ligatures);
}

// Serialize writes: load→spread→save is not atomic, so two concurrent
// patches (e.g. a font pick racing a recording-mode choice) could each load
// the pre-write state and the second save would resurrect stale keys.
let configWriteChain: Promise<void> = Promise.resolve();

/**
 * Merge a partial patch into config.json (load → spread → save) so writers
 * never drop each other's keys — writes are chained, one at a time. The
 * backend persists the blob opaquely; the frontend owns the schema. The
 * merge is SHALLOW: patch whole top-level values, never a nested key alone.
 */
export function persistConfigPatch(patch: Record<string, unknown>): Promise<void> {
  configWriteChain = configWriteChain.then(async () => {
    try {
      const current = await invoke<Record<string, unknown>>('load_config');
      await invoke('save_config', { config: { ...current, ...patch } });
    } catch (err) {
      console.error('Failed to persist config:', err);
    }
  });
  return configWriteChain;
}

/** Native folder picker; resolves to the chosen absolute path or null. */
export async function chooseFolder(title = 'Open folder'): Promise<string | null> {
  const chosen = await openDialog({ directory: true, title });
  return typeof chosen === 'string' && chosen ? chosen : null;
}
