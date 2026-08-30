# Marvelous

A fast, standalone desktop reader/editor for the markdown your AI tools write — and a review surface for the changes they make.

![Marvelous — live markdown rendering with wikilinks and backlinks, per-file history with diffs, and a structure minimap](docs/screenshot.png)

Coding agents produce two things worth looking at: a growing pile of markdown (notes, specs, plans, findings) and a stream of edits to files you own. Marvelous is built for both. Open any folder — no import, no database, no sync service — and it reads what is already on disk.

## Reading an AI-written wiki

A knowledge base written incrementally by an assistant is dense, cross-linked, and full of diagrams. Marvelous is tuned for navigating it:

- **Wikilinks** — `[[note]]` autocomplete, hover previews, click-to-open, and a backlinks panel that answers "what else references this?"
- **Mermaid diagrams** render inline; GFM tables render as tables (double-click a cell to edit), task lists as checkboxes
- **Outline bar** with fuzzy heading search — jump around a 500-line spec without scrolling
- **In-document search** (Ctrl+F) with match markers in the minimap, so you can see match density across the whole file
- **Minimap that draws structure, not just text** — headings, code blocks, tables, diagrams, images, lists, and quotes each render as their own shape, so you recognize a document by its silhouette
- **Four modes** — live preview (inline render while editing), source, split, and full preview

## Reviewing what an agent changed

When a tool rewrites your files, the question is always *what exactly changed, and do I want all of it?*

- **Side-by-side compare** of the working file against any past version, equal-width panes with hunk-mapped scroll sync so identical regions stay pinned to each other
- **Per-hunk transfer** — a chevron beside every changed block pulls that block back from the older version. Take back one paragraph, keep the rest
- **The compare pane is editable** — fix things in place while you review, with per-hunk undo, and save without leaving the diff
- **Restore point** — the first transfer snapshots the file, so a whole review session's worth of block-reverts is one click away from undone
- **Per-file history** with diffs, and one-click revert to any earlier version
- **Repo monitor bar** — pin the folders you care about as chips with live git status dots; see at a glance which repos have uncommitted work

## Safe to leave open while something else writes

Agents do not ask before touching a file, and they do not wait for you to close it.

- **External-change detection** — when another tool writes a file you have open, a banner says how much changed and how many writes have landed, and offers three ways out: reload it, keep yours, or review it block by block in the compare pane and pull back only the parts you want
- **Detection is content-based** — a tool that rewrites a file without changing anything, or changes only line endings, stays silent. You are told when something actually differs, not when something was touched
- **Atomic saves** — a save writes a neighbouring temp file and renames it into place, so anything reading that path gets the old bytes or the new ones, never half of each

## Managing files

Right-click anything in either tree — the workspace tree or the built-in file explorer.

- **New note, new folder, rename, duplicate, move, delete** — deletes go to the OS recycle bin, never a hard unlink
- **Deliberately narrow on folders.** Marvelous creates them, and renames them while they are still empty. It will not move or delete a populated folder — your file manager does that properly, has an undo this app cannot offer, and is one click away in the same menu
- **Copy path or workspace-relative path**, reveal in the file manager, open a terminal there
- **Version history and compare-with** on any file inside the repository

## Git-aware, not git-dependent

If the folder you open sits inside a git repository, Marvelous activates version handling automatically. Saving opens a panel that shows the impact before you commit to it (`+N added · −M removed`), and each repo remembers how you want to work:

- **Record versions** — annotate the save with a note ("what changed?") and record it as a version
- **Just save** — write the bytes, leave history alone

Closing the window over unsaved files prompts once, and lets you name the resulting version as a checkpoint. Commits are index-safe — Marvelous records the file you saved, never whatever else you had staged.

If the folder is not a git repo, all of that quietly disappears and Marvelous is a plain reader/editor. It never runs `git init` for you.

## Also in the box

- **Code files** — syntax highlighting for ~20 languages, theme-matched
- **PDF and HTML viewing** in-app (sandboxed; PDFs via the native engine)
- **12 themes**, configurable fonts, and a status bar carrying caret position, document stats, repository state, and a keyboard-shortcut reference
- **Open with** — the installer registers Marvelous for markdown and common text formats. Double-clicking an associated file opens it directly, focusing the running window if there is one, and reveals it in the built-in file explorer

## Development

```bash
npm install
npm run tauri dev   # full app (vite on :5174 + cargo)
```

Frontend-only checks: `npx tsc -b && npx vite build`. Backend: `cd src-tauri && cargo check`. Extension-list invariants: `npm run check:exts`.

`npm run hooks:install` installs a pre-commit hook that runs the extension-list check. Git hooks are not tree-resident, so a fresh clone has none until you run it.

Built with Tauri 2, React 19, CodeMirror 6, and git2 (libgit2).

## License

MIT — see [LICENSE](LICENSE). Notable third-party components: Tauri (MIT/Apache-2.0), CodeMirror 6 (MIT), jsdiff (BSD-3-Clause), highlight.js (BSD-3-Clause), mermaid (MIT), and libgit2 (GPLv2 with Linking Exception, linked via the git2 crate). Bundled fonts are covered by their own licenses — see [src/assets/fonts/LICENSES.md](src/assets/fonts/LICENSES.md).
