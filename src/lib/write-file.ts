import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '../stores/editorStore';

/** Write a document to disk and adopt what was written as its tab's new
 *  baseline: one render clears dirty and externallyModified together.
 *  Returns the content as written. Throws when the write fails, leaving the
 *  tab as it was. Saving with version recording is built on this. */
export async function writeFile(path: string, content: string): Promise<string> {
  const updated = await invoke<string>('save_file', { path, content });
  useEditorStore.getState().reloadTab(path, updated);
  return updated;
}
