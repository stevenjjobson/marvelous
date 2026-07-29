// Surgical text-edit of a single markdown table cell, round-tripping to the canonical
// source. We replace ONLY the edited cell's content span — never re-serialize the whole
// table — so the author's column whitespace / alignment / ragged rows stay untouched.
//
// Offsets returned are relative to the table source string passed in (the live-preview
// block widget holds that source's doc range, so a caller adds its `from` to get a doc
// position). The split mirrors the render-side `splitCells` in MarkdownEditor's TableWidget
// (unescaped `|` delimits; leading/trailing empty cells from outer pipes are dropped) so a
// rendered `<td>`'s column index lines up with the source cell.

export interface CellSpan {
  /** content-start offset within the table source (after trimming the cell's whitespace) */
  from: number;
  /** content-end offset within the table source */
  to: number;
}

/**
 * Split one physical table line into cells, returning each cell's trimmed *content* span
 * as offsets within `line`. An empty / whitespace-only cell yields a zero-width span.
 */
export function splitCellSpans(line: string): CellSpan[] {
  // Raw interior segments between unescaped pipes.
  const segs: { from: number; to: number }[] = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) { i++; continue; } // escaped char — skip both
    if (line[i] === '|') { segs.push({ from: start, to: i }); start = i + 1; }
  }
  segs.push({ from: start, to: line.length });
  // Drop leading/trailing whitespace-only segments (outer pipes), matching the render split.
  if (segs.length && line.slice(segs[0].from, segs[0].to).trim() === '') segs.shift();
  if (segs.length && line.slice(segs[segs.length - 1].from, segs[segs.length - 1].to).trim() === '') segs.pop();
  // Trim each segment to its content span (source offsets; escapes left intact).
  return segs.map(({ from, to }) => {
    const raw = line.slice(from, to);
    const lead = raw.length - raw.trimStart().length;
    const cFrom = from + lead;
    return { from: cFrom, to: cFrom + raw.trim().length };
  });
}

/**
 * Locate the content span of a cell in a markdown table's source.
 * `displayRow` 0 = the header row; 1.. = body rows (the delimiter row is skipped), matching
 * the rendered `<thead>`/`<tbody>` order. Returns null if the row/col can't be resolved
 * (out of range, no table structure) — the caller MUST abort rather than guess.
 */
export function locateTableCell(tableSrc: string, displayRow: number, col: number): CellSpan | null {
  const phys: { text: string; start: number }[] = [];
  let off = 0;
  for (const piece of tableSrc.split('\n')) {
    phys.push({ text: piece, start: off });
    off += piece.length + 1; // + newline
  }
  const rows = phys.filter((l) => l.text.trim() !== ''); // mirrors the render-side non-empty filter
  if (rows.length < 2) return null;
  // rows[0]=header, rows[1]=delimiter, rows[2..]=body.
  // displayRow 0 → rows[0]; displayRow d>=1 (body row d-1) → rows[d+1].
  const physical = displayRow === 0 ? rows[0] : rows[displayRow + 1];
  if (!physical) return null;
  const spans = splitCellSpans(physical.text);
  if (col < 0 || col >= spans.length) return null;
  return { from: physical.start + spans[col].from, to: physical.start + spans[col].to };
}

/**
 * Escape a new cell value for markdown-table source: collapse newlines (illegal in a table
 * cell) to a space, escape `|` → `\|`, trim (cells are trimmed on render so edge whitespace
 * is insignificant).
 */
export function escapeCell(text: string): string {
  return text.replace(/\r?\n/g, ' ').trim().replace(/\|/g, '\\|');
}
