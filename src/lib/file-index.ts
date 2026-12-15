// Flat, searchable view of the workspace — the corpus the Ctrl+K palette
// fuzzy-matches file names against.
//
// Derived from workspaceStore.tree rather than from a second backend walk,
// deliberately: the tree IS the recursive FILE_EXTS walk already, so a
// flattened copy is by construction exactly what the sidebar shows. A separate
// corpus would be a fifth hand-synced extension list for check-ext-sync to
// police, and would let the palette offer a file the tree does not show — or
// miss one it does.
//
// list_markdown_files stays untouched: wikilink autocomplete wants the
// markdown-only corpus, and this one is deliberately wider.

import { normalizePath } from './path';
import type { FileNode } from './types';

export interface FileEntry {
  /** Filename WITH extension, as the tree shows it — a palette that hid
   *  extensions could not tell notes.md from notes.txt. */
  name: string;
  path: string;
  /** Containing folder relative to the workspace root; '' at the root.
   *  Searched as well as shown, so "lib wiki" finds src/lib/wikilink.ts. */
  dir: string;
}

/** Depth-first flatten of the workspace tree to its files, sorted by name so
 *  the empty-query list reads alphabetically rather than in walk order.
 *  Folders contribute their children only — a folder is not something the
 *  palette can open. */
export function flattenTree(nodes: FileNode[], root: string): FileEntry[] {
  const rootLen = normalizePath(root).length;
  const out: FileEntry[] = [];

  const visit = (list: FileNode[]) => {
    for (const node of list) {
      if (node.is_dir) {
        visit(node.children);
        continue;
      }
      const full = normalizePath(node.path);
      const cut = full.lastIndexOf('\\');
      out.push({
        name: node.name,
        path: node.path,
        // cut === rootLen means the file sits directly in the root, so there
        // is no relative folder to show.
        dir: cut > rootLen ? full.slice(rootLen + 1, cut) : '',
      });
    }
  };
  visit(nodes);

  out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.dir.localeCompare(b.dir));
  return out;
}

/** Whether two listings name the same paths in the same order. */
export function sameEntries(a: { path: string }[], b: { path: string }[]): boolean {
  return a.length === b.length && a.every((e, i) => e.path === b[i].path);
}

/** Whether two walks of the workspace found the same files and folders. */
export function sameTree(a: FileNode[], b: FileNode[]): boolean {
  return (
    a.length === b.length &&
    a.every((n, i) => n.path === b[i].path && n.is_dir === b[i].is_dir && sameTree(n.children, b[i].children))
  );
}
