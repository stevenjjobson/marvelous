// Context-menu item sets for the Workspace tree — files and folders get
// SEPARATE lists rather than one list with conditionals, because the useful
// actions genuinely differ (a folder has no version history; a file has no
// children to create).
//
// Kept out of FileTree.tsx so ExplorerTree can adopt the same sets later
// without a second implementation.
//
// Phase A: non-destructive only. Rename / Delete / Duplicate / Move / New live
// in Phase B, which needs backend commands and the path re-keying that makes
// them safe against open tabs.

import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Columns2, Copy, ExternalLink, FolderOpen, History, Star, StarOff } from 'lucide-react';
import { useEditorStore, viewerKindForPath } from '../../stores/editorStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { openFileByPath } from '../../lib/open-file';
import { basename } from '../../lib/path';
import type { ContextMenuItem } from '../shared/UniversalContextMenu';

/** Path relative to the open workspace root, or the absolute path when it sits
 *  outside (OS-opened guests) — never a broken half-relative string. */
function relativeToWorkspace(path: string): string {
  const root = useWorkspaceStore.getState().workspace?.path;
  if (!root) return path;
  const norm = (p: string) => p.replace(/\//g, '\\');
  const r = norm(root).replace(/\\+$/, '');
  const p = norm(path);
  return p.toLowerCase().startsWith(`${r.toLowerCase()}\\`) ? p.slice(r.length + 1) : p;
}

/** Both of these have to open the file FIRST. The side panel is rendered with
 *  `filePath={activeTab.path}` and EditorPane clears any compareState whose
 *  path is not the active tab — so acting on a row that isn't the active tab
 *  would either target the wrong file or be undone on the next render. */
async function openVersionHistory(path: string): Promise<void> {
  await openFileByPath(path);
  useEditorStore.getState().setHistoryOpen(true);
}

/** The reference's "Merge entire file with…", routed through the compare pane —
 *  so it lands as per-hunk transfer rather than a whole-file merge. */
async function compareWith(subjectPath: string): Promise<void> {
  await openFileByPath(subjectPath);
  const picked = await openDialog({
    multiple: false,
    title: 'Compare with…',
    // Steering the picker away from pdf/html is the real guard: those carry no
    // text and must never reach read_file. The check below is the backstop for
    // an "All files" pick.
    filters: [{ name: 'Text', extensions: ['md', 'markdown', 'txt', 'yaml', 'yml', 'json', 'toml'] }],
  });
  if (typeof picked !== 'string' || !picked) return;
  if (viewerKindForPath(picked)) {
    console.error('Compare with: refusing a viewer file (no text to diff):', picked);
    return;
  }
  try {
    const fromContent = await invoke<string>('read_file', { path: picked });
    useEditorStore.getState().setCompareState({
      path: subjectPath,
      fromHash: 'file',
      toHash: 'unsaved',
      fromLabel: basename(picked),
      toLabel: 'This file',
      fromContent,
      toContent: '', // substituted with the live buffer in EditorPane
    });
  } catch (err) {
    console.error('Compare with failed:', err);
  }
}

/** Entries common to both menus, so the two lists can't drift apart. */
function sharedItems(path: string): ContextMenuItem[] {
  const isFav = useWorkspaceStore.getState().favorites.includes(path);
  return [
    isFav
      ? { label: 'Remove from Favorites', icon: StarOff, action: () => useWorkspaceStore.getState().removeFavorite(path) }
      : { label: 'Add to Favorites', icon: Star, action: () => useWorkspaceStore.getState().addFavorite(path) },
    { label: '', action: () => {}, divider: true },
    // Two flat entries rather than Obsidian's submenu — UniversalContextMenu
    // has no submenu support, and adding one to show two items is not worth it.
    { label: 'Copy path', icon: Copy, action: () => void navigator.clipboard.writeText(path) },
    { label: 'Copy relative path', icon: Copy, action: () => void navigator.clipboard.writeText(relativeToWorkspace(path)) },
    { label: '', action: () => {}, divider: true },
    { label: 'Show in system explorer', icon: ExternalLink, action: () => void invoke('reveal_in_explorer', { path }) },
  ];
}

export function fileMenuItems(path: string): ContextMenuItem[] {
  return [
    { label: 'Open version history', icon: History, action: () => void openVersionHistory(path) },
    { label: 'Compare with…', icon: Columns2, action: () => void compareWith(path) },
    { label: '', action: () => {}, divider: true },
    ...sharedItems(path),
    { label: 'Open in default app', icon: ExternalLink, action: () => void invoke('open_path_default', { path }) },
  ];
}

export function folderMenuItems(path: string): ContextMenuItem[] {
  return [
    { label: 'Open folder in system explorer', icon: FolderOpen, action: () => void invoke('reveal_in_explorer', { path }) },
    { label: '', action: () => {}, divider: true },
    ...sharedItems(path).filter((it) => it.label !== 'Show in system explorer'),
  ];
}
