export type ThemeName = 'forge-dark' | 'forge-light' | 'midnight' | 'paper' | 'nord' | 'dracula' | 'one-dark' | 'solarized-dark' | 'catppuccin' | 'github-dark' | 'gruvbox' | 'dark-2026';

export type EditorMode = 'edit' | 'live' | 'split' | 'preview';

export interface EditorTab {
  path: string;
  title: string;
  content: string;
  dirty: boolean;
  externallyModified?: boolean;
  /** Stripped content as last read from — or written to — disk. The baseline
   *  the file watcher compares against: `content` can't serve, since on a
   *  dirty tab it holds the user's buffer and every check would report a
   *  change that isn't there. Stored RAW (EOL untouched) so it can never leak
   *  into a write and rewrite a CRLF file's bytes; comparisons normalize via
   *  cleanForDiff instead. */
  diskContent?: string;
  /** Disk text as read when the banner was raised. Accepting the banner
   *  ("Keep mine") promotes this to diskContent — without that the disk still
   *  differs from the baseline and the very next event re-raises it. */
  pendingDiskContent?: string;
  /** External writes seen since the banner was last cleared. */
  externalWrites?: number;
  /** Size of what the other tool did — baseline vs disk, NOT disk vs buffer,
   *  so the user's own unsaved typing is never counted as theirs. */
  externalStat?: { added: number; removed: number };
  /** Non-null: read-only viewer tab (content stays ''; never saved). 'pdf',
   *  'html' or an object type's id, from viewerKindForPath. */
  viewerKind?: string;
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

/** One wikilink occurrence (mirror of Rust WikiRefSpan). `offset`/`len` are
 *  BYTE offsets into the file as it was scanned, covering the stem alone. */
export interface WikiRefSpan {
  line: number;
  /** Inside a fenced block or inline code. Offered for update, never
   *  pre-selected — a quoted example is usually meant to stay put, but that
   *  is the reader's call, not the app's. */
  inCode: boolean;
  offset: number;
  len: number;
  stem: string;
  context: string;
}

/** Mirror of Rust TextRewrite — the unsaved-buffer rewrite result. */
export interface TextRewrite {
  text: string;
  replaced: number;
}

/** One referencing file and its occurrences (mirror of Rust WikiFileRefs).
 *  `byteLen` is the length at scan time — the guard fs_rewrite_spans checks
 *  before it will write. */
export interface WikiFileRefs {
  path: string;
  title: string;
  byteLen: number;
  refs: WikiRefSpan[];
}

/** Mirrors of Rust SpanEdit / FileRewrite / RewriteOutcome. */
export interface SpanEdit {
  offset: number;
  len: number;
  expect: string;
  replacement: string;
}

export interface FileRewrite {
  path: string;
  expectLen: number;
  spans: SpanEdit[];
}

export interface RewriteOutcome {
  path: string;
  written: boolean;
  reason: string | null;
}

/** Mirror of Rust GitStatus. */
export interface GitStatus {
  branch: string;
  is_clean: boolean;
  uncommitted_count: number;
  repo_root: string;
  /** Linked `git worktree` checkout — saves land on ITS branch. */
  is_worktree: boolean;
  /** Current commit, null before the first one. */
  head: string | null;
}

/** Mirror of Rust CommitOutcome — the honest result of a versioned save.
 *  `unchanged` = empty-commit guard (content already matches history). */
export interface CommitOutcome {
  kind: 'committed' | 'unchanged';
  short_hash: string;
}

/** Per-repository recording mode: 'record' = every save becomes a version
 *  (knowledgebase persona); 'manual' = plain writes, history stays the
 *  user's (coder persona). Absent from the map = not yet chosen. */
export type RecordingMode = 'record' | 'manual';

/** Mirror of Rust GitLogEntry. */
export interface GitLogEntry {
  hash: string;
  short_hash: string;
  message: string;
  author: string;
  timestamp: string;
  /** Marvelous worded the message itself ("Update notes.md"). */
  auto_message: boolean;
  /** What the user called this version ("Name this version" on closing). */
  names: string[];
  /** One file's log: this version started from the next older one's text.
   *  False where two branches interleave. */
  continues_older: boolean;
  /** One file's log: the version that removed the file. */
  deleted: boolean;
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
