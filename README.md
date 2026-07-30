# Marvelous

A fast, standalone desktop markdown reader/editor with git-aware version history.

![Marvelous — live markdown rendering with outline, wikilinks, per-file git history, and minimap](docs/screenshot.png)

Open any folder of markdown files and read or edit them with:

- **Four modes** — source edit, live preview (Obsidian-style inline render), split, and preview
- **Mermaid diagrams**, GFM tables (double-click a cell to edit), task-list checkboxes, inline images
- **Wikilinks** — `[[note]]` autocomplete, hover previews, click-to-open, backlinks panel
- **Code files** — syntax highlighting for ~20 languages, theme-matched
- **PDF and HTML viewing** in-app (sandboxed; PDFs via the native engine)
- **Minimap** with click-to-jump, drag-scrub, and diff change markers
- **Outline bar** with fuzzy heading search
- **Repo monitor bar** — pin folders/repos as chips with live git status dots
- **12 themes** and configurable fonts

## Git-aware, not git-dependent

If the folder you open is inside a git repository, Marvelous activates version handling automatically:

- Every save is auto-committed (`Update <file>`)
- Per-file history panel with diffs
- Side-by-side comparison of any past version against the current file, with changed-line highlighting
- One-click revert to a previous version

If the folder is not a git repo, all of that quietly disappears and Marvelous is a plain reader/editor. It never runs `git init` for you.

## Open with

The installer registers Marvelous for markdown and common text formats. Double-clicking an associated file opens it directly — focusing the running window if there is one — and reveals it in the built-in file explorer.

## Development

```bash
npm install
npm run tauri dev   # full app (vite on :5174 + cargo)
```

Frontend-only checks: `npx tsc -b && npx vite build`. Backend: `cd src-tauri && cargo check`. Extension-list invariants: `npm run check:exts`.

Built with Tauri 2, React 19, CodeMirror 6, and git2 (libgit2).

## License

MIT — see [LICENSE](LICENSE). Notable third-party components: Tauri (MIT/Apache-2.0), CodeMirror 6 (MIT), jsdiff (BSD-3-Clause), highlight.js (BSD-3-Clause), mermaid (MIT), and libgit2 (GPLv2 with Linking Exception, linked via the git2 crate). Bundled fonts are covered by their own licenses — see [src/assets/fonts/LICENSES.md](src/assets/fonts/LICENSES.md).        
