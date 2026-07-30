import { diffLines } from 'diff';
import { normalizeEol, stripDfdLayers } from './dfd';

/** Comparison cleaning shared by every diff surface: human content only
 *  (DFD layers stripped — git-blob/disk content never crosses the tab
 *  boundary, so it arrives raw) with EOL normalized — an edited tab is LF
 *  while disk/blob content may be CRLF; unnormalized, every line diffs as
 *  changed. Comparison-only: never write cleaned content back to disk. */
export const cleanForDiff = (s: string) => normalizeEol(stripDfdLayers(s));

/** Positional line diff via jsdiff's Myers algorithm. Callers pass
 *  already-cleaned content (cleanForDiff). */
export function computeLineDiff(a: string, b: string): { aChanged: Set<number>; bChanged: Set<number> } {
  const aChanged = new Set<number>();
  const bChanged = new Set<number>();
  let aLine = 1;
  let bLine = 1;
  for (const part of diffLines(a, b)) {
    const count = part.count ?? 0;
    if (part.removed) {
      for (let i = 0; i < count; i++) aChanged.add(aLine + i);
      aLine += count;
    } else if (part.added) {
      for (let i = 0; i < count; i++) bChanged.add(bLine + i);
      bLine += count;
    } else {
      aLine += count;
      bLine += count;
    }
  }
  return { aChanged, bChanged };
}

/** Line-correspondence maps between two texts (1-based, index 0 unused).
 *  Unchanged regions map 1:1; a line inside a changed region maps to the
 *  counterpart region's start on the other side. Built from the same
 *  diffLines walk as computeLineDiff so decorations and any consumer
 *  (e.g. diff-pane scroll alignment) agree on hunk boundaries. Callers
 *  pass already-cleaned content (cleanForDiff). */
export function computeLineMaps(a: string, b: string): { aToB: number[]; bToA: number[] } {
  const aToB: number[] = [0];
  const bToA: number[] = [0];
  let aLine = 1;
  let bLine = 1;
  for (const part of diffLines(a, b)) {
    const count = part.count ?? 0;
    if (part.removed) {
      for (let i = 0; i < count; i++) aToB[aLine + i] = bLine;
      aLine += count;
    } else if (part.added) {
      for (let i = 0; i < count; i++) bToA[bLine + i] = aLine;
      bLine += count;
    } else {
      for (let i = 0; i < count; i++) {
        aToB[aLine + i] = bLine + i;
        bToA[bLine + i] = aLine + i;
      }
      aLine += count;
      bLine += count;
    }
  }
  return { aToB, bToA };
}

/** Line-level impact summary (save panel "+N added · −M removed").
 *  Cleans both sides itself — safe to feed raw disk + live buffer. */
export function countLineChanges(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(cleanForDiff(before), cleanForDiff(after))) {
    const count = part.count ?? 0;
    if (part.added) added += count;
    else if (part.removed) removed += count;
  }
  return { added, removed };
}
