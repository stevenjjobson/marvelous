import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { persistConfigPatch } from '../lib/config';
import { isInside, normalizePath } from '../lib/path';
import type { DirEntry, FileNode, GitStatus, MarkdownFileEntry, RecordingMode, WorkspaceInfo } from '../lib/types';

export type SidebarMode = 'workspace' | 'explorer';

interface WorkspaceState {
  workspace: WorkspaceInfo | null;
  tree: FileNode[];
  /** Flat markdown list for wikilink completion/resolution. */
  markdownFiles: MarkdownFileEntry[];
  /**
   * Bumped whenever which-note-links-to-which could have changed: a file
   * operation, or a rename's link rewrite.
   *
   * A rename re-keys the open tab immediately but rewrites the links only
   * once the review is confirmed, so anything holding a link scan keyed on
   * the file path alone refetches in the gap between the two and caches the
   * empty answer. Watching this as well is what closes that window.
   */
  linkGraphVersion: number;
  bumpLinkGraph: () => void;
  selectedFilePath: string | null;
  expandedDirs: Set<string>;

  // Explorer sidebar — lazy Windows-style tree rooted at the user folder.
  sidebarMode: SidebarMode;
  homeDir: string | null;
  /** Loaded directory levels, keyed by absolute path. */
  explorerChildren: Record<string, DirEntry[]>;
  expandedExplorerDirs: Set<string>;
  /** Drive roots for the "This PC" section. */
  drives: DirEntry[];
  /** Pinned folder paths for the Explorer sidebar, persisted in config.json. */
  favorites: string[];
  /**
   * Header workspace pins — repos/folders monitored from the header strip.
   * Deliberately SEPARATE from Explorer `favorites`; persisted as
   * config.pinned_workspaces.
   */
  pinnedWorkspaces: string[];
  /** Per-pin git state (repo monitors), keyed by pin path. Missing key =
   *  not probed yet; null = not a git repo. Event-driven refresh only —
   *  no polling timers (behaviour.md rule). */
  pinStatuses: Record<string, GitStatus | null>;
  /** Which pinned folders are Obsidian vaults, keyed by pin path. Filled in
   *  the same sweep as pinStatuses — one extra stat per pin. */
  pinVaults: Record<string, boolean>;
  /** Per-repo recording mode, keyed by GitStatus.repo_root (worktrees key
   *  separately by design — each is its own deliberate choice). Absent key
   *  = not yet chosen; the save panel's tab defaults through
   *  lastRecordingMode and the choice is written by the first save.
   *  Persisted as config.recording_modes. */
  recordingModes: Record<string, RecordingMode>;
  /** Default tab for repos with no stored mode: the mode last saved-with
   *  anywhere. Persisted as config.last_recording_mode. */
  lastRecordingMode: RecordingMode | null;

  openWorkspace: (path: string) => Promise<void>;
  /** openWorkspace + persist as config.last_workspace for next launch. */
  openWorkspaceAndRemember: (path: string) => Promise<void>;
  refreshTree: () => Promise<void>;
  refreshGit: () => Promise<void>;
  setSelectedFile: (path: string | null) => void;
  toggleDir: (path: string) => void;

  setSidebarMode: (mode: SidebarMode) => void;
  ensureHomeLoaded: () => Promise<void>;
  toggleExplorerDir: (path: string) => Promise<void>;
  /** Expand-only reveal: open every ancestor from the root down to dirPath. */
  expandExplorerTo: (dirPath: string) => Promise<void>;
  /** Expand every ancestor from the workspace root down to dirPath. */
  expandWorkspaceTo: (dirPath: string) => void;
  /** Fold the Explorer back to its roots and drop the cached listings. */
  collapseExplorer: () => void;
  setFavorites: (favorites: string[]) => void;
  addFavorite: (path: string) => void;
  removeFavorite: (path: string) => void;
  setPinnedWorkspaces: (paths: string[]) => void;
  addPinnedWorkspace: (path: string) => void;
  removePinnedWorkspace: (path: string) => void;
  /** Hydration only — replaces state without persisting. */
  setRecordingModes: (modes: Record<string, RecordingMode>, last: RecordingMode | null) => void;
  /** Record the mode a save actually used for one repo root and persist
   *  the FULL map (config merge is shallow — never patch one key blindly)
   *  plus the global last-used default. */
  setRecordingMode: (repoRoot: string, mode: RecordingMode) => void;
  /** Probe git state for pins. Full sweep by default; pass a file path to
   *  probe only the pins containing it (the post-save case). Fired on
   *  pin-list changes (store subscription below), window focus, workspace
   *  switch, and after saves — never on a timer. */
  refreshPinStatuses: (onlyContaining?: string) => Promise<void>;
}

// In-flight coalescing for pin probes — triggers cluster (launch+drain,
// focus+save), and each probe is a full git worktree status per pin.
let pinRefreshInFlight = false;
let pinRefreshQueued = false;

function persistFavorites(favorites: string[]) {
  void persistConfigPatch({ favorites });
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  workspace: null,
  tree: [],
  markdownFiles: [],
  linkGraphVersion: 0,
  selectedFilePath: null,
  expandedDirs: new Set<string>(),

  sidebarMode: (localStorage.getItem('marvelous-sidebar-mode') as SidebarMode) || 'workspace',
  homeDir: null,
  explorerChildren: {},
  expandedExplorerDirs: new Set<string>(),
  drives: [],
  favorites: [],
  pinnedWorkspaces: [],
  pinStatuses: {},
  pinVaults: {},
  recordingModes: {},
  lastRecordingMode: null,

  openWorkspace: async (path: string) => {
    const workspace = await invoke<WorkspaceInfo>('open_workspace', { path });
    set({ workspace, selectedFilePath: null, expandedDirs: new Set<string>() });
    await get().refreshTree();
  },

  openWorkspaceAndRemember: async (path: string) => {
    await get().openWorkspace(path);
    // Deliberately opening a workspace (pin click, open-folder) should land
    // in its file tree, not wherever the sidebar last was. The OS-open path
    // (openFromSystem) sets 'explorer' AFTER this, so its reveal still wins.
    get().setSidebarMode('workspace');
    void persistConfigPatch({ last_workspace: path });
    void get().refreshPinStatuses();
  },

  refreshTree: async () => {
    if (!get().workspace) return;
    try {
      const [tree, markdownFiles] = await Promise.all([
        invoke<FileNode[]>('list_workspace_files'),
        invoke<MarkdownFileEntry[]>('list_markdown_files'),
      ]);
      set((s) => ({ tree, markdownFiles, linkGraphVersion: s.linkGraphVersion + 1 }));
    } catch (err) {
      console.error('Failed to refresh workspace tree:', err);
    }
  },

  bumpLinkGraph: () => set((s) => ({ linkGraphVersion: s.linkGraphVersion + 1 })),

  // Re-read git status (branch/dirty) after saves so the header badge stays live.
  refreshGit: async () => {
    const ws = get().workspace;
    if (!ws) return;
    try {
      const git = await invoke<WorkspaceInfo['git']>('git_repo_status');
      set({ workspace: { ...ws, git } });
    } catch (err) {
      console.error('Failed to refresh git status:', err);
    }
  },

  setSelectedFile: (path) => set({ selectedFilePath: path }),

  toggleDir: (path) =>
    set((state) => {
      const next = new Set(state.expandedDirs);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return { expandedDirs: next };
    }),

  setSidebarMode: (mode) => {
    localStorage.setItem('marvelous-sidebar-mode', mode);
    set({ sidebarMode: mode });
    if (mode === 'explorer') void get().ensureHomeLoaded();
  },

  ensureHomeLoaded: async () => {
    if (get().homeDir) return;
    try {
      const [home, drives] = await Promise.all([
        invoke<string>('get_home_dir'),
        invoke<DirEntry[]>('list_drives'),
      ]);
      const entries = await invoke<DirEntry[]>('list_dir', { path: home });
      set((state) => ({
        homeDir: home,
        drives,
        explorerChildren: { ...state.explorerChildren, [home]: entries },
      }));
    } catch (err) {
      console.error('Failed to load home directory:', err);
    }
  },

  toggleExplorerDir: async (path) => {
    const { expandedExplorerDirs, explorerChildren } = get();
    const next = new Set(expandedExplorerDirs);
    if (next.has(path)) {
      next.delete(path);
      set({ expandedExplorerDirs: next });
      return;
    }
    next.add(path);
    set({ expandedExplorerDirs: next });
    if (!explorerChildren[path]) {
      try {
        const entries = await invoke<DirEntry[]>('list_dir', { path });
        set((state) => ({
          explorerChildren: { ...state.explorerChildren, [path]: entries },
        }));
      } catch (err) {
        console.error('Failed to list directory:', path, err);
      }
    }
  },

  expandExplorerTo: async (dirPath) => {
    await get().ensureHomeLoaded();
    const { homeDir } = get();

    // Pick the subtree root: Home when the path lives under it, else the
    // drive root ("C:\" — matches list_drives output). UNC paths match
    // neither: bail (the file still opens; only the tree reveal is skipped).
    let root: string;
    if (homeDir && isInside(dirPath, homeDir)) {
      root = homeDir;
    } else if (/^[a-zA-Z]:[\\/]/.test(dirPath)) {
      root = dirPath.slice(0, 3).replace('/', '\\');
    } else {
      return;
    }

    // Ancestor chain from root down to dirPath, expand-only (never collapse).
    const remainder = dirPath.slice(root.length).replace(/^[\\/]+/, '');
    const segments = remainder ? remainder.split(/[\\/]/) : [];
    const chain: string[] = [root];
    let current = root;
    for (const seg of segments) {
      current = current.endsWith('\\') ? current + seg : `${current}\\${seg}`;
      chain.push(current);
    }

    for (const dir of chain) {
      set((state) => {
        if (state.expandedExplorerDirs.has(dir)) return {};
        const next = new Set(state.expandedExplorerDirs);
        next.add(dir);
        return { expandedExplorerDirs: next };
      });
      if (!get().explorerChildren[dir]) {
        try {
          const entries = await invoke<DirEntry[]>('list_dir', { path: dir });
          set((state) => ({
            explorerChildren: { ...state.explorerChildren, [dir]: entries },
          }));
        } catch (err) {
          console.error('Failed to list directory during reveal:', dir, err);
          return;
        }
      }
    }
  },

  // Hydration path (main.tsx reads config.favorites) — no persist echo.
  // Clearing the children cache alongside the expansion set makes this a
  // refresh as well as a collapse: every folder re-reads from disk on its next
  // expand, which is the only way to see what an agent wrote while the tree
  // was sitting open. The home listing is kept so the tree does not blank out.
  // Ancestors are derived by walking UP the path string rather than rebuilt
  // from the root downward: the tree's node paths come from the Rust walker,
  // and a reconstructed path that differs by a separator or by case would not
  // match the Set entries the tree actually checks.
  expandWorkspaceTo: (dirPath) => {
    const root = get().workspace?.path;
    if (!root || !isInside(dirPath, root)) return;
    const rootLower = normalizePath(root).toLowerCase();
    const next = new Set(get().expandedDirs);
    let cur = normalizePath(dirPath);
    while (cur.toLowerCase() !== rootLower && cur.length > rootLower.length) {
      next.add(cur);
      const cut = cur.lastIndexOf('\\');
      if (cut <= 0) break;
      cur = cur.slice(0, cut);
    }
    set({ expandedDirs: next });
  },

  collapseExplorer: () => {
    const home = get().homeDir;
    const children = get().explorerChildren;
    set({
      expandedExplorerDirs: new Set<string>(),
      explorerChildren: home && children[home] ? { [home]: children[home] } : {},
    });
  },

  setFavorites: (favorites) => set({ favorites }),

  addFavorite: (path) => {
    const next = [...get().favorites.filter((f) => f !== path), path];
    set({ favorites: next });
    persistFavorites(next);
  },

  removeFavorite: (path) => {
    const next = get().favorites.filter((f) => f !== path);
    set({ favorites: next });
    persistFavorites(next);
  },

  // Hydration path (main.tsx reads config.pinned_workspaces) — no persist echo.
  setPinnedWorkspaces: (paths) => set({ pinnedWorkspaces: paths }),

  addPinnedWorkspace: (path) => {
    const next = [...get().pinnedWorkspaces.filter((p) => p !== path), path];
    set({ pinnedWorkspaces: next });
    void persistConfigPatch({ pinned_workspaces: next });
    // Status refresh rides the pin-list subscription below.
  },

  removePinnedWorkspace: (path) => {
    const next = get().pinnedWorkspaces.filter((p) => p !== path);
    set({ pinnedWorkspaces: next });
    void persistConfigPatch({ pinned_workspaces: next });
  },

  setRecordingModes: (modes, last) => set({ recordingModes: modes, lastRecordingMode: last }),

  setRecordingMode: (repoRoot, mode) => {
    const next = { ...get().recordingModes, [repoRoot]: mode };
    set({ recordingModes: next, lastRecordingMode: mode });
    void persistConfigPatch({ recording_modes: next, last_recording_mode: mode });
  },

  refreshPinStatuses: async (onlyContaining?: string) => {
    const all = get().pinnedWorkspaces;
    const pins = onlyContaining
      ? all.filter((p) => isInside(onlyContaining, p))
      : all;
    if (pins.length === 0) return;
    if (pinRefreshInFlight) {
      // Coalesce: rerun ONE full sweep after the current one finishes
      // (full, since the queued call's scope is dropped).
      pinRefreshQueued = true;
      return;
    }
    pinRefreshInFlight = true;
    try {
      const entries = await Promise.all(
        pins.map(async (path) => {
          try {
            const [status, vault] = await Promise.all([
              invoke<GitStatus | null>('git_status_for_path', { path }),
              invoke<boolean>('is_obsidian_vault', { path }).catch(() => false),
            ]);
            return [path, status, vault] as const;
          } catch {
            return [path, null, false] as const;
          }
        }),
      );
      // Full sweep REPLACES (prunes unpinned keys); scoped sweep merges.
      const statuses = Object.fromEntries(entries.map(([p, st]) => [p, st]));
      const vaults = Object.fromEntries(entries.map(([p, , v]) => [p, v]));
      set((state) => ({
        pinStatuses: onlyContaining ? { ...state.pinStatuses, ...statuses } : statuses,
        pinVaults: onlyContaining ? { ...state.pinVaults, ...vaults } : vaults,
      }));
    } finally {
      pinRefreshInFlight = false;
      if (pinRefreshQueued) {
        pinRefreshQueued = false;
        void get().refreshPinStatuses();
      }
    }
  },
}));

// Pin-monitor wiring lives with the store: any pin-list change (hydration,
// add, unpin) triggers a full sweep — unpin prunes its stale status via the
// full-refresh replace. Window focus catches commits made outside the app.
let prevPins = useWorkspaceStore.getState().pinnedWorkspaces;
useWorkspaceStore.subscribe((state) => {
  if (state.pinnedWorkspaces !== prevPins) {
    prevPins = state.pinnedWorkspaces;
    void state.refreshPinStatuses();
  }
});
window.addEventListener('focus', () => {
  void useWorkspaceStore.getState().refreshPinStatuses();
});
