// THE markdown line classifier — where a source line's rendered content begins,
// and how far a wrapped continuation of it is pushed in.
//
// Five sites computed slices of this independently before this module: the
// minimap's layout pass, four private regexes in the minimap's DRAW pass (a
// second copy of the heading test among them), and the live-preview decoration
// builder's own hang arithmetic. minimap.ts's own comment says its shared
// regexes exist "so the three passes cannot drift" — which was true of the
// three it named and not of the four beside them. This is the same collection
// `lib/path` and `lib/wikilink` already are: the copies did not merely repeat
// each other, they answered slightly different questions and would have
// disagreed the moment one was corrected.
//
// It lives in `lib/` because the dependency cannot run the other way:
// MarkdownEditor imports minimap, so a fact both need belongs below both.
//
// NOT to be merged with MarkdownEditor's own `classifyLine`, which answers a
// similar-sounding question from the LEZER TREE. That one is strictly better
// where a tree exists — a `#` inside a fence resolves under FencedCode, so the
// gutter shows the code glyph rather than H1 — and this one exists only because
// its callers have no tree to consult: the minimap lays out the entire
// document including everything off screen, where CodeMirror has parsed
// nothing. The two are different abstractions meeting different constraints,
// and the source-text form is named for its input so the difference is visible
// at every call site.

export type LineKind = 'plain' | 'heading' | 'quote' | 'task' | 'ordered' | 'bullet';

export interface LineFacts {
  kind: LineKind;
  /** Leading whitespace, in characters. */
  indent: number;
  /** Source index where RENDERED content begins — past a heading's hidden `#`
   *  run, a quote's `>` markers, or a list marker and the space after it.
   *  Consumes ALL trailing spaces of the marker, so `-   item` reports the
   *  index of `item`. */
  contentFrom: number;
  /** Heading level 1–6, or 0. */
  headingLevel: number;
  /** Columns a WRAPPED continuation line is inset by, for list items only.
   *
   *  Deliberately not `contentFrom`: the live preview's hanging indent is
   *  built from the marker plus ONE space, so `-   item` hangs by 2 even
   *  though its content starts at 4. The decoration and this number have to
   *  agree exactly or the minimap mismeasures the very lines it is correcting,
   *  so the CM6 side calls this rather than recomputing it. 0 for everything
   *  that is not a list item. */
  hangCh: number;
  /** Task items only: the box is ticked. */
  checked: boolean;
  /** Ordered items only: the number as written, for the minimap glyph. */
  ordinal: string;
}

const HEADING = /^(#{1,6})\s/;
const QUOTE = /^(\s*)((?:>\s*)+)/;
// `[-*+] \[x\]` — matched before ORDERED and BULLET, which would both claim it.
const TASK = /^(\s*)([-*+])\s+\[([ xX])\]\s?/;
const ORDERED = /^(\s*)(\d{1,3})[.)]\s+/;
const BULLET = /^(\s*)([-*+])\s+/;

const PLAIN: LineFacts = {
  kind: 'plain', indent: 0, contentFrom: 0, headingLevel: 0,
  hangCh: 0, checked: false, ordinal: '',
};

/** Classify one line of markdown SOURCE. Pure and allocation-light — the
 *  minimap calls it once per line for the whole document on every layout
 *  rebuild, so it must stay a handful of regex tests. */
export function classifySourceLine(text: string): LineFacts {
  const h = HEADING.exec(text);
  if (h) {
    return { ...PLAIN, kind: 'heading', headingLevel: h[1].length, contentFrom: h[0].length };
  }

  const q = QUOTE.exec(text);
  if (q) {
    return { ...PLAIN, kind: 'quote', indent: q[1].length, contentFrom: q[0].length };
  }

  const t = TASK.exec(text);
  if (t) {
    // The marker is the `-`; the checkbox widget is sized to occupy exactly the
    // two columns `- ` gave up, so a task hangs the same as a plain bullet.
    return {
      ...PLAIN, kind: 'task', indent: t[1].length, contentFrom: t[0].length,
      hangCh: t[1].length + 2, checked: t[3] !== ' ',
    };
  }

  const o = ORDERED.exec(text);
  if (o) {
    return {
      ...PLAIN, kind: 'ordered', indent: o[1].length, contentFrom: o[0].length,
      // digits + the `.` or `)` + one space
      hangCh: o[1].length + o[2].length + 2, ordinal: o[2],
    };
  }

  const b = BULLET.exec(text);
  if (b) {
    return {
      ...PLAIN, kind: 'bullet', indent: b[1].length, contentFrom: b[0].length,
      hangCh: b[1].length + 2,
    };
  }

  return PLAIN;
}
