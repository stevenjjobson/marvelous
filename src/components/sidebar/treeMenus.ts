// Context-menu item sets for BOTH sidebar trees.
//
// Four lists — (workspace | explorer) × (file | folder) — composed from shared
// pieces in ONE module so they cannot drift apart. The trees differ in exactly
// one place: only Explorer folders offer "Open as Workspace", because that is
// what Explorer is for.
//
// Scope is narrow on purpose: folders cannot be moved or deleted, and rename
// only while empty. That is what keeps every path change a SINGLE path, so
// nothing here re-keys a prefix across the stores — the class of bug where one
// missed match silently strands state.

import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Columns2, Copy, CopyPlus, ExternalLink, FilePlus, FolderInput, FolderOpen, FolderPlus, GitCommit, History, PenLine, Pin, PinOff, Star, StarOff, Terminal, Trash2 } from 'lucide-react';
import { useEditorStore, viewerKindForPath } from '../../stores/editorStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { openFileByPath } from '../../lib/open-file';
import { basename, dirname, isInside, normalizePath, samePath } from '../../lib/path';
import { resolveRecordingMode } from '../../lib/recording';
import { createFolder, createNote, duplicateFile, moveFile, renameEntry, trashFile } from '../../lib/file-ops';
import { useDialogStore } from '../../stores/dialogStore';
import { useLinkUpdateStore } from '../../stores/linkUpdateStore';
import { planLinkUpdate, stemOf, type LinkUpdatePlan } from '../../lib/link-update';
import type { RecordingMode } from '../../lib/types';
import type { ContextMenuItem } from '../shared/UniversalContextMenu';

export type TreeKind = 'workspace' | 'explorer';

/** Path relative to the open workspace root, or the absolute path when it sits
 *  outside (Explorer rows and OS-opened guests routinely do) — never a broken
 *  half-relative string. */
function relativeToWorkspace(path: string): string {
  const root = useWorkspaceStore.getState().workspace?.path;
  if (!root) return path;
  const r = normalizePath(root);
  const q = normalizePath(path);
  return isInside(path, root) && q.length > r.length ? q.slice(r.length + 1) : q;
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

const divider: ContextMenuItem = { label: '', action: () => {}, divider: true };

/** Two flat rows rather than Obsidian's submenu: UniversalContextMenu has no
 *  submenu support, and adding one to hold two items is not worth it.
 *
 *  "Relative" only means something inside the workspace. Outside it,
 *  relativeToWorkspace returns the absolute path — so the second entry would
 *  be a verbatim duplicate of the first, which Explorer rows would hit
 *  constantly. */
function copyItems(path: string): ContextMenuItem[] {
  const root = useWorkspaceStore.getState().workspace?.path;
  const inWorkspace = root != null && isInside(path, root);
  return [
    { label: 'Copy path', icon: Copy, action: () => void navigator.clipboard.writeText(path) },
    ...(inWorkspace
      ? [{ label: 'Copy relative path', icon: Copy, action: () => void navigator.clipboard.writeText(relativeToWorkspace(path)) }]
      : []),
  ];
}

/**
 * Version history, offered only where it can actually answer.
 *
 * git_file_history opens the repo from the WORKSPACE path, not from the file's
 * own — so a file outside the workspace's repo either errors or comes back
 * with an empty log, which reads as "no history" when the truth is "wrong
 * question". Explorer browses the whole filesystem, so most of what it shows
 * is in that position.
 *
 * Hidden vs greyed is deliberate. In the workspace tree the absence wants
 * explaining, because that is exactly where someone expects history to exist.
 * While browsing in Explorer, an unavailable entry on every folder is noise.
 */
function historyItems(tree: TreeKind, path: string): ContextMenuItem[] {
  const git = useWorkspaceStore.getState().workspace?.git;
  if (git && isInside(path, git.repo_root)) {
    return [{ label: 'Open version history', icon: History, action: () => void openVersionHistory(path) }];
  }
  if (tree !== 'workspace') return [];
  return [{
    label: 'Open version history',
    icon: History,
    action: () => {},
    disabled: true,
    disabledReason: git
      ? 'This file sits outside the repository, so it has no version history.'
      : 'This folder is not a git repository. Marvelous keeps version history only inside one — it never creates a repository for you.',
  }];
}

/** FOLDERS ONLY. workspaceStore documents `favorites` as pinned FOLDER paths
 *  and ExplorerTree renders every one of them with is_dir: true — so a
 *  favourited file becomes a row that shows a chevron and expands to nothing.
 *  File bookmarks would need their own storage and their own render. */
function favoriteItem(path: string): ContextMenuItem {
  const isFav = useWorkspaceStore.getState().favorites.includes(path);
  return isFav
    ? { label: 'Remove from Favorites', icon: StarOff, action: () => useWorkspaceStore.getState().removeFavorite(path) }
    : { label: 'Add to Favorites', icon: Star, action: () => useWorkspaceStore.getState().addFavorite(path) };
}

/** Header workspace pins — deliberately a different list from Explorer
 *  favorites, which is why both entries appear together. A favorite is a
 *  shortcut in the Explorer sidebar; a pin is a monitored repo in the header,
 *  carrying its own git state dot and switchable in one click. */
function pinItem(path: string): ContextMenuItem {
  const pinned = useWorkspaceStore.getState().pinnedWorkspaces.includes(path);
  return pinned
    ? { label: 'Unpin from header', icon: PinOff, action: () => useWorkspaceStore.getState().removePinnedWorkspace(path) }
    : { label: 'Pin to header', icon: Pin, action: () => useWorkspaceStore.getState().addPinnedWorkspace(path) };
}

function openAsWorkspaceItem(path: string): ContextMenuItem {
  return {
    label: 'Open as Workspace',
    icon: FolderInput,
    action: () => {
      const ws = useWorkspaceStore.getState();
      // openWorkspaceAndRemember persists config.last_workspace, so the choice
      // survives a restart the way picking a folder from the dialog does.
      void ws.openWorkspaceAndRemember(path).then(() => ws.setSidebarMode('workspace'));
    },
  };
}

/** Ask for a name, then run the operation. The dialog stays open and shows
 *  the message when the backend refuses — which is why those refusals are
 *  written as prose rather than error codes. */
function askName(
  title: string,
  initialValue: string,
  confirmLabel: string,
  run: (name: string) => Promise<unknown>,
  detail?: () => Promise<string | null>,
) {
  useDialogStore.getState().ask({
    kind: 'input',
    title,
    initialValue,
    confirmLabel,
    detail,
    onConfirm: async (name) => { await run(name); },
  });
}

/**
 * What a rename is about to affect, counted rather than merely disclaimed.
 *
 * Counts through planLinkUpdate, as the Backlinks pane does, so this number and
 * the review's number are the same number — the plan drops links that resolve
 * to a different file of the same name, and the backend scan ignores anything
 * inside a code fence. A warning that says four and a review that offers three
 * is worse than no warning.
 *
 * Returns null when nothing links here, so the dialog stays quiet in the
 * common case. Only meaningful inside the workspace, which planLinkUpdate
 * enforces — the scan resolves against the open workspace root, so an Explorer
 * file elsewhere has no answer to give.
 */
/**
 * The plan the warning was computed from, handed to the confirm rather than
 * scanned again.
 *
 * The warning's scan runs while the dialog is already on screen; a second one
 * on confirm would run with the dialog waiting on it, which is the stall the
 * first one was arranged to avoid. Reusing it is safe because the plan is not
 * trusted at write time either way — fs_rewrite_spans re-checks each file's
 * length and each span's text, so anything that changed in between is skipped
 * and reported instead of written blind.
 */
let plannedRename: LinkUpdatePlan | null = null;

function renameConsequence(path: string): () => Promise<string | null> {
  return async () => {
    const plan = await planLinkUpdate(path);
    plannedRename = plan;
    if (plan.files.length === 0) return null;
    const names = plan.files.slice(0, 4).map((f) => f.title || basename(f.path));
    const rest = plan.files.length - names.length;
    const list = names.join(', ') + (rest > 0 ? ', and ' + rest + ' more' : '');
    const subject = plan.files.length === 1 ? '1 note links' : plan.files.length + ' notes link';
    // Quoted links are counted separately rather than folded in — they are
    // offered unticked, so folding them in would promise more than the review
    // is about to do by default.
    const quoted =
      plan.totalCodeRefs > 0
        ? ' (plus ' + plan.totalCodeRefs + ' inside code, left alone unless you ask)'
        : '';
    return subject + ' to this: ' + list + quoted + '. You can update them after the rename.';
  };
}

/**
 * Rename, then offer to point the inbound links at the new name.
 *
 * The scan runs BEFORE the rename and the review opens after it: the links
 * still name the old stem while they are being found, and the new name does
 * not exist yet. A rename that fails never reaches the review.
 */
async function renameWithLinks(path: string, name: string): Promise<void> {
  const plan =
    plannedRename && samePath(plannedRename.oldPath, path)
      ? plannedRename
      : await planLinkUpdate(path);
  plannedRename = null;
  const newPath = await renameEntry(path, name);
  if (plan.files.length === 0) return;
  useLinkUpdateStore.getState().open(plan, stemOf(newPath));
}

function renameItem(path: string): ContextMenuItem {
  // A folder is renameable only while empty. hasChildren is a reliable NO
  // when true; false is inconclusive, because the tree lists only displayable
  // files — a folder of images looks childless here and is not empty. So a
  // known-populated folder is greyed out with a reason, and everything else
  // is offered with the backend as the authority.
  return {
    label: 'Rename…',
    icon: PenLine,
    action: () =>
      askName('Rename', basename(path), 'Rename', (name) => renameWithLinks(path, name), renameConsequence(path)),
  };
}

function deleteItem(path: string): ContextMenuItem {
  const tab = useEditorStore.getState().tabs.find((t) => t.path === path);
  const name = basename(path);
  return {
    label: 'Delete',
    icon: Trash2,
    danger: true,
    action: () =>
      useDialogStore.getState().ask({
        kind: 'confirm',
        title: `Delete ${name}?`,
        // Say which way it goes — recycle bin is recoverable, and an open
        // tab with unsaved edits is not, so both belong in the question.
        message: tab?.dirty
          ? `It goes to the recycle bin. ${name} is open with unsaved changes, and those will be discarded.`
          : 'It goes to the recycle bin, so you can restore it from there.',
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: async () => { await trashFile(path); },
      }),
  };
}

function fileItems(tree: TreeKind, path: string): ContextMenuItem[] {
  return [
    ...historyItems(tree, path),
    divider,
    renameItem(path),
    { label: 'Duplicate', icon: CopyPlus, action: () => void duplicateFile(path) },
    {
      label: 'Move to…',
      icon: FolderInput,
      action: () => void pickFolderAndMove(path),
    },
    deleteItem(path),
    divider,
    // Reads two files and diffs them — no git involved, so it works anywhere.
    { label: 'Compare with…', icon: Columns2, action: () => void compareWith(path) },
    divider,
    ...copyItems(path),
    divider,
    { label: 'Show in system explorer', icon: ExternalLink, action: () => void invoke('reveal_in_explorer', { path }) },
    // Labelled the way Windows 11's own context menu labels it, rather than
    // "default shell" — people look for the word they already know.
    { label: 'Open in terminal', icon: Terminal, action: () => void invoke('open_in_shell', { path }) },
    { label: 'Open in default app', icon: ExternalLink, action: () => void invoke('open_path_default', { path }) },
  ];
}

/** Whether Marvelous commits your saves is a REPOSITORY setting, not a folder
 *  one — so this appears only on rows that actually live inside the workspace's
 *  repo, and the label says "repo" rather than "here". The badge in the header
 *  carries the same control for a workspace with no folder rows to right-click. */
function recordingItems(path: string): ContextMenuItem[] {
  const ws = useWorkspaceStore.getState();
  const git = ws.workspace?.git;
  if (!git || !isInside(path, git.repo_root)) return [];
  const mode = resolveRecordingMode(git.repo_root, ws.recordingModes, ws.lastRecordingMode);
  const next: RecordingMode = mode === 'record' ? 'manual' : 'record';
  return [
    {
      label: mode === 'record' ? 'Stop recording versions in this repo' : 'Record versions in this repo',
      icon: GitCommit,
      action: () => useWorkspaceStore.getState().setRecordingMode(git.repo_root, next),
    },
    divider,
  ];
}

async function pickFolderAndMove(path: string): Promise<void> {
  const picked = await openDialog({
    directory: true,
    title: 'Move to…',
    // Without this the picker opens wherever it was last used, which is
    // rarely near the file being moved.
    defaultPath: dirname(path) || undefined,
  });
  if (typeof picked !== 'string' || !picked) return;
  try {
    await moveFile(path, picked);
  } catch (err) {
    // No dialog is open to show this in — the folder picker has closed.
    console.error('Move failed:', err);
  }
}

function folderItems(tree: TreeKind, path: string, hasChildren?: boolean): ContextMenuItem[] {
  return [
    // Explorer's whole purpose is finding a folder to work in; the workspace
    // tree's is working in the one already open.
    { label: 'New note', icon: FilePlus, action: () => askName('New note', 'Untitled.md', 'Create', (name) => createNote(path, name)) },
    { label: 'New folder', icon: FolderPlus, action: () => askName('New folder', 'New folder', 'Create', (name) => createFolder(path, name)) },
    // Offered only when the folder can actually take it. hasChildren is a
    // one-directional signal: true means definitely not empty, false proves
    // nothing, because the tree lists only displayable files and a folder of
    // images looks childless. So a known-populated folder simply has no entry,
    // and everything else defers to the backend, which checks the real thing
    // at the moment of the operation.
    ...(hasChildren ? [] : [renameItem(path)]),
    divider,
    ...(tree === 'explorer' ? [openAsWorkspaceItem(path)] : []),
    favoriteItem(path),
    pinItem(path),
    divider,
    ...recordingItems(path),
    ...copyItems(path),
    divider,
    { label: 'Open folder in system explorer', icon: FolderOpen, action: () => void invoke('reveal_in_explorer', { path }) },
    { label: 'Open in terminal', icon: Terminal, action: () => void invoke('open_in_shell', { path }) },
  ];
}

/** Right-click on empty tree space. The workspace root has no row of its own,
 *  so without this there is no way to create anything at the top level. */
export function rootMenuItems(rootPath: string): ContextMenuItem[] {
  return [
    { label: 'New note', icon: FilePlus, action: () => askName('New note', 'Untitled.md', 'Create', (name) => createNote(rootPath, name)) },
    { label: 'New folder', icon: FolderPlus, action: () => askName('New folder', 'New folder', 'Create', (name) => createFolder(rootPath, name)) },
    divider,
    { label: 'Open folder in system explorer', icon: FolderOpen, action: () => void invoke('reveal_in_explorer', { path: rootPath }) },
    { label: 'Open in terminal', icon: Terminal, action: () => void invoke('open_in_shell', { path: rootPath }) },
  ];
}

/** Right-click on empty space in the EXPLORER tree.
 *
 *  Deliberately not the workspace root menu. Explorer shows three roots at
 *  once — Favorites, Home, This PC — so "New note here" has no unambiguous
 *  target, and inferring one from whatever was last clicked would make the
 *  destination depend on invisible state. Creation stays on folder rows, where
 *  the target is the row you right-clicked. What is left is tree-level. */
export function explorerRootMenuItems(homeDir: string | null): ContextMenuItem[] {
  const ws = useWorkspaceStore.getState();
  return [
    { label: 'Collapse all and refresh', icon: FolderOpen, action: () => ws.collapseExplorer() },
    ...(homeDir
      ? [
          { label: '', action: () => {}, divider: true } as ContextMenuItem,
          { label: 'Open home folder', icon: FolderOpen, action: () => void invoke('reveal_in_explorer', { path: homeDir }) },
          { label: 'Open home in terminal', icon: Terminal, action: () => void invoke('open_in_shell', { path: homeDir }) },
        ]
      : []),
  ];
}

/** THE menu builder — every right-click in either tree resolves through here. */
export function treeMenuItems(tree: TreeKind, path: string, isDir: boolean, hasChildren?: boolean): ContextMenuItem[] {
  return isDir ? folderItems(tree, path, hasChildren) : fileItems(tree, path);
}
