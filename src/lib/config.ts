import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

/**
 * Merge a partial patch into config.json (load → spread → save) so concurrent
 * writers never drop each other's keys. The backend persists the blob opaquely;
 * the frontend owns the schema.
 */
export async function persistConfigPatch(patch: Record<string, unknown>) {
  try {
    const current = await invoke<Record<string, unknown>>('load_config');
    await invoke('save_config', { config: { ...current, ...patch } });
  } catch (err) {
    console.error('Failed to persist config:', err);
  }
}

/** Native folder picker; resolves to the chosen absolute path or null. */
export async function chooseFolder(title = 'Open folder'): Promise<string | null> {
  const chosen = await openDialog({ directory: true, title });
  return typeof chosen === 'string' && chosen ? chosen : null;
}
