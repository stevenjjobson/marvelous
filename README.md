# Marvelous

A fast, standalone desktop viewer for markdown and the files that sit beside it, with light editing. One document per window, filling it.

Open a markdown file from Windows, drop one on the window, or press Ctrl+O. Marvelous reads what is on disk: no import, no database, no sync service.

## Reading

- **Four views:** live preview (rendered while you edit), source, split, and full preview
- **Mermaid diagrams** render inline and open full size; GFM tables render as tables, task lists as checkboxes
- **Pictures, sound, video and PDF** open full page, and play inside notes: `![](clip.mp4)` is a player, `![](report.pdf#page=4)` shows that page
- **Wikilinks:** `[[note]]` completes, previews on hover and opens the note, among the markdown files beside the document
- **Outline bar** with fuzzy heading search, and **in-document search** (Ctrl+F) with match markers in the minimap
- **A minimap that draws structure:** headings, code blocks, tables, diagrams, pictures, lists and quotes each have their own shape
- **Code files** with syntax highlighting for about 20 languages
- **Web pictures** load by default; turn them off and a document can no longer tell a site that you opened it

## Editing

- Edit in place and save with **Ctrl+S**; **Save As** writes a copy elsewhere
- Opening another document, or closing the window, offers to save unsaved changes first
- **Saves are atomic:** the file is written beside itself and renamed into place, so anything reading it gets the old bytes or the new ones, never half of each
- **Changes from other programs are noticed.** When another tool writes the open file, a banner says how much changed and offers to reload it, keep yours, or compare the two block by block. A rewrite that changes nothing stays silent

## The window

- Each file opens in its own window, so two documents can sit side by side
- **12 themes**, configurable fonts, and Ctrl+wheel zoom for the editor and the preview
- With no document open, the window lists the documents you opened lately

## Development

```bash
npm install
npm run tauri dev   # vite on :5175 + cargo
```

Frontend checks: `npm run build`. Backend: `cd src-tauri && cargo check`. Extension-list invariants: `npm run check:exts`.

`npm run hooks:install` installs a pre-commit hook that runs those checks. Git hooks are not tree-resident, so a fresh clone has none until you run it.

Built with Tauri 2, React 19 and CodeMirror 6.

## License

MIT — see [LICENSE](LICENSE). Notable third-party components: Tauri (MIT/Apache-2.0), CodeMirror 6 (MIT), jsdiff (BSD-3-Clause), highlight.js (BSD-3-Clause), mermaid (MIT) and pdf.js (Apache-2.0). Bundled fonts are covered by their own licenses — see [src/assets/fonts/LICENSES.md](src/assets/fonts/LICENSES.md).
