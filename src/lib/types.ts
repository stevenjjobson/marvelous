export type ThemeName = 'forge-dark' | 'forge-light' | 'midnight' | 'paper' | 'nord' | 'dracula' | 'one-dark' | 'solarized-dark' | 'catppuccin' | 'github-dark' | 'gruvbox' | 'dark-2026';

export type EditorMode = 'edit' | 'live' | 'split' | 'preview';

export interface EditorTab {
  path: string;
  title: string;
  content: string;
  dirty: boolean;
  externallyModified?: boolean;
  /** Non-null: read-only iframe viewer tab (content stays ''; never saved). */
  viewerKind?: 'pdf' | 'html';
}

/** One node of the workspace file tree (mirror of Rust FileNode). */
export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: FileNode[];
}

/** One level of a directory (mirror of Rust DirEntry) — Explorer lazy tree. */
export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

/** Flat markdown-file entry (mirror of Rust MarkdownFileEntry) — wikilink
 *  autocomplete + click resolution. */
export interface MarkdownFileEntry {
  title: string;
  path: string;
}

/** Mirror of Rust GitStatus. */
export interface GitStatus {
  branch: string;
  is_clean: boolean;
  uncommitted_count: number;
  repo_root: string;
}

/** Mirror of Rust GitLogEntry. */
export interface GitLogEntry {
  hash: string;
  short_hash: string;
  message: string;
  author: string;
  timestamp: string;
}

/** Mirror of Rust CommitFileChange. */
export interface CommitFileChange {
  path: string;
  insertions: number;
  deletions: number;
}

/** Mirror of Rust CommitDetails. */
export interface CommitDetails {
  hash: string;
  short_hash: string;
  subject: string;
  body: string;
  author: string;
  timestamp: string;
  files: CommitFileChange[];
  total_insertions: number;
  total_deletions: number;
}

/** Mirror of Rust WorkspaceInfo. `git` is null when the opened folder is
 *  not inside a git repository — every git surface keys off that. */
export interface WorkspaceInfo {
  path: string;
  name: string;
  git: GitStatus | null;
}

/** Mirror of Rust Backlink. */
export interface Backlink {
  path: string;
  title: string;
  context: string;
}
