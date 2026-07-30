import { openFileByPath } from '../lib/open-file';
import { saveFile } from '../lib/save-file';

export function useFileOperations() {
  // Thin delegates — openFileByPath and saveFile in src/lib are THE
  // implementations (viewer routing / title convention; save + auto-commit).
  const openFileInEditor = (path: string, titleOverride?: string) =>
    openFileByPath(path, titleOverride ? { title: titleOverride } : undefined);

  return { openFileInEditor, saveFile };
}
