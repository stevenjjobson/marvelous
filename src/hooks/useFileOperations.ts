import { openFileByPath } from '../lib/open-file';

export function useFileOperations() {
  // Thin delegate — openFileByPath in src/lib is THE implementation
  // (viewer routing, title convention).
  const openFileInEditor = (path: string, titleOverride?: string) =>
    openFileByPath(path, titleOverride ? { title: titleOverride } : undefined);

  return { openFileInEditor };
}
