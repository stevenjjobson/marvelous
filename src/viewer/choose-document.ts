import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { openFileByPath } from '../lib/open-file';
import objectExts from '../lib/object-exts.json';

/** Ask for a document with the system's Open dialog and open it. */
export async function chooseDocument(): Promise<void> {
  const media = Object.values(objectExts as Record<string, string[]>).flat();
  const chosen = await openDialog({
    title: 'Open a document',
    multiple: false,
    filters: [
      { name: 'Documents', extensions: ['md', 'markdown', 'txt', 'yaml', 'yml', 'toml', 'json', 'pdf', 'html', 'htm', ...media] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (typeof chosen === 'string' && chosen) await openFileByPath(chosen);
}
