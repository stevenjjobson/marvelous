import { diffLines } from 'diff';
import { cleanOnLoad, normalizeEol } from './content-filters';

/** Comparison cleaning shared by every diff surface: human content only
 *  (cleaned as a tab is on load — git-blob/disk content never crosses the tab
 *  boundary, so it arrives raw) with EOL normalized — an edited tab is LF
 *  while disk/blob content may be CRLF; unnormalized, every line diffs as
 *  changed. Comparison-only: never write cleaned content back to disk. */
export const cleanForDiff = (s: string) => normalizeEol(cleanOnLoad(s));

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

export type HunkKind = 'add' | 'remove' | 'change';

/** One transfer-bar hunk. Kind names the effect of applying `←` (copy the
 *  b/commit block into the a/current side): 'add' inserts commit-only lines,
 *  'remove' deletes current-only lines, 'change' replaces a block.
 *  Line ranges are 1-based count-encoded; count===0 is an empty range whose
 *  `from` is the insertion point (content lands BEFORE that line; may be
 *  docLines+1 = append at EOF). Char offsets are [start, end) into the SAME
 *  cleaned strings computeHunks ran on — byte-exact including trailing-newline
 *  presence, which is what makes applyHunk pure slicing. */
export interface Hunk {
  kind: HunkKind;
  aFrom: number; aCount: number;
  bFrom: number; bCount: number;
  aStart: number; aEnd: number;
  bStart: number; bEnd: number;
}

/** Hunk list from the SAME diffLines walk as computeLineDiff/computeLineMaps,
 *  so transfer buttons agree with the green/red bands and scroll alignment.
 *  A removed part adjacent to an added part (either order) pairs into one
 *  'change' hunk; an unchanged part between them breaks the pairing. Callers
 *  pass already-cleaned content (cleanForDiff). */
export function computeHunks(a: string, b: string): Hunk[] {
  const hunks: Hunk[] = [];
  let aLine = 1, bLine = 1, aPos = 0, bPos = 0;
  // One changed part held back to see whether the next part pairs with it.
  let pending: {
    removed: boolean; from: number; count: number; start: number; end: number;
    otherLine: number; otherPos: number; // insertion point on the other side
  } | null = null;

  const flush = () => {
    if (!pending) return;
    hunks.push(pending.removed
      ? { kind: 'remove',
          aFrom: pending.from, aCount: pending.count, aStart: pending.start, aEnd: pending.end,
          bFrom: pending.otherLine, bCount: 0, bStart: pending.otherPos, bEnd: pending.otherPos }
      : { kind: 'add',
          aFrom: pending.otherLine, aCount: 0, aStart: pending.otherPos, aEnd: pending.otherPos,
          bFrom: pending.from, bCount: pending.count, bStart: pending.start, bEnd: pending.end });
    pending = null;
  };

  for (const part of diffLines(a, b)) {
    const count = part.count ?? 0;
    const len = part.value.length;
    if (part.removed) {
      if (pending && !pending.removed) {
        // added-then-removed order (defensive; jsdiff emits removed first)
        hunks.push({ kind: 'change',
          aFrom: aLine, aCount: count, aStart: aPos, aEnd: aPos + len,
          bFrom: pending.from, bCount: pending.count, bStart: pending.start, bEnd: pending.end });
        pending = null;
      } else {
        flush(); // same-type adjacency can't occur in jsdiff output; fail-soft anyway
        pending = { removed: true, from: aLine, count, start: aPos, end: aPos + len,
                    otherLine: bLine, otherPos: bPos };
      }
      aLine += count; aPos += len;
    } else if (part.added) {
      if (pending?.removed) {
        hunks.push({ kind: 'change',
          aFrom: pending.from, aCount: pending.count, aStart: pending.start, aEnd: pending.end,
          bFrom: bLine, bCount: count, bStart: bPos, bEnd: bPos + len });
        pending = null;
      } else {
        flush();
        pending = { removed: false, from: bLine, count, start: bPos, end: bPos + len,
                    otherLine: aLine, otherPos: aPos };
      }
      bLine += count; bPos += len;
    } else {
      flush(); // an unchanged part breaks any pairing
      aLine += count; aPos += len;
      bLine += count; bPos += len;
    }
  }
  flush();
  return hunks;
}

/** Copy one hunk's b-text (right/commit side) into a (left/current side).
 *  a and b MUST be the same cleaned strings computeHunks ran on — the char
 *  offsets are meaningless against anything else. Returns null (caller
 *  no-ops) when an offset no longer fits: a stale hunk raced a content
 *  change. */
export function applyHunk(a: string, b: string, hunk: Hunk): string | null {
  if (hunk.aStart > hunk.aEnd || hunk.aEnd > a.length) return null;
  if (hunk.bStart > hunk.bEnd || hunk.bEnd > b.length) return null;
  return a.slice(0, hunk.aStart) + b.slice(hunk.bStart, hunk.bEnd) + a.slice(hunk.aEnd);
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
