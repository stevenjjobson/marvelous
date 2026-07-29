import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '../stores/editorStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { openFileByPath } from '../lib/open-file';

export function useFileOperations() {
  // Thin delegate — openFileByPath is THE open implementation (viewer
  // routing, title convention, selection); the store strips DFD layers.
  const openFileInEditor = (path: string, titleOverride?: string) =>
    openFileByPath(path, titleOverride ? { title: titleOverride } : undefined);

  const saveFile = async (path: string, content: string) => {
    try {
      const updated = await invoke<string>('save_file', { path, content });
      // One render: adopt saved content as the new baseline AND clear
      // dirty + externallyModified together.
      useEditorStore.getState().reloadTab(path, updated);

      // Background: auto-commit when (and only when) the workspace is a git
      // repo — the command silently no-ops otherwise. Refresh the git badge
      // afterwards so branch dirt state stays live.
      invoke('git_auto_commit', { path, action: 'update' })
        .then(() => {
          const ws = useWorkspaceStore.getState();
          void ws.refreshGit();
          // Scoped: a save can only dirty the repos containing the file.
          void ws.refreshPinStatuses(path);
        })
        .catch(() => {});

      return updated;
    } catch (err) {
      console.error('Failed to save file:', err);
      throw err;
    }
  };

  return { openFileInEditor, saveFile };
}
