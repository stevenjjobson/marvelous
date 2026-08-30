/** Strip DFD machine-generated layers from file content: dfd_* frontmatter
 * fields and everything after the <!-- DFD:COMPRESSED --> marker.
 *
 * Both are appended by the tool that authored the file. The frontmatter
 * fields hold indexing metadata — a table of contents, content hashes, token
 * counts — and the marked tail holds a condensed restatement of the document
 * for machine reading. Neither is prose, neither is edited by hand, and both
 * are regenerated from the body whenever it changes.
 *
 * As of the 2026-07-29 content-model ruling this runs AT FILE OPEN (and
 * reload), so the in-memory document is pure human content — the editor,
 * minimap, outline, diff, and line counts all share one true geometry.
 * Saves write the stripped content as-is: the authoring tool
 * derives these layers from the human body, so a layer-less save is simply
 * an unprocessed body that gets its layers regenerated — they are derived
 * data, never authored by hand.
 *
 * Safe no-op for files without frontmatter or marker (code, txt, json...).
 */
/** Normalize line endings to LF. Deliberately NOT part of stripDfdLayers
 *  (whose output is written to disk by Save As — its name promises
 *  DFD-only semantics) and NOT applied at the tab boundary (that would
 *  change bytes-on-disk for untouched CRLF files on save). Compose
 *  explicitly where comparison semantics need it (DiffPane). */
export function normalizeEol(s: string): string {
  return s.replace(/\r\n?/g, '\n');
}

export function stripDfdLayers(raw: string): string {
  // Strip everything after the DFD compressed marker
  const compressedIdx = raw.indexOf('\n<!-- DFD:COMPRESSED -->');
  let content = compressedIdx !== -1 ? raw.slice(0, compressedIdx) : raw;

  // Strip dfd_* fields from YAML frontmatter
  if (content.startsWith('---\n') || content.startsWith('---\r\n')) {
    const fmEnd = content.indexOf('\n---', 4);
    if (fmEnd !== -1) {
      const fmBlock = content.slice(0, fmEnd + 4);
      const lines = fmBlock.split('\n');
      const filtered: string[] = [];
      let skippingDfd = false;
      for (const line of lines) {
        if (line.startsWith('dfd_')) {
          skippingDfd = true;
          continue;
        }
        if (skippingDfd && (line.startsWith('  ') || line.startsWith('- '))) {
          continue; // continuation of dfd_ multi-line value
        }
        skippingDfd = false;
        filtered.push(line);
      }
      content = filtered.join('\n') + content.slice(fmEnd + 4);
    }
  }
  return content;
}
