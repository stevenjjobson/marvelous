// The editor's search, applied to rendered text.
//
// Preview and Split show the document with its markdown turned into a page, so
// CodeMirror's own highlighter has nothing to mark there. This finds the same
// search in the text a reader sees and paints it with the CSS Custom Highlight
// API, which colours ranges without touching the DOM react-markdown owns.

/** A search as the editor's panel holds it. */
export interface LiveFind {
  search: string;
  caseSensitive: boolean;
  regexp: boolean;
  wholeWord: boolean;
  /** Backslash escapes are text, not escapes. */
  literal: boolean;
}

export function sameFind(a: LiveFind | null, b: LiveFind | null): boolean {
  if (a === null || b === null) return a === b;
  return a.search === b.search && a.caseSensitive === b.caseSensitive
    && a.regexp === b.regexp && a.wholeWord === b.wholeWord && a.literal === b.literal;
}

/** The search as a RegExp under CodeMirror's rules, or null when it can match
 *  nothing. One difference: a space in a plain search also matches a line
 *  break, because a wrapped source line reads as one line on the page. */
export function findPattern(find: LiveFind): RegExp | null {
  if (!find.search) return null;
  let source = find.search;
  if (!find.regexp) {
    if (!find.literal) {
      source = source.replace(/\\([nrt\\])/g, (_, c: string) =>
        c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : '\\');
    }
    source = source.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, '[ \\n]');
  }
  try {
    return new RegExp(source, find.caseSensitive ? 'gmu' : 'gimu');
  } catch {
    return null;
  }
}

const WORD = /[\p{L}\p{N}_]/u;

/** Both ends of the match sit at a word boundary. */
function isWholeWord(text: string, from: number, to: number): boolean {
  const word = (i: number) => i >= 0 && i < text.length && WORD.test(text[i]);
  return !(word(from - 1) && word(from)) && !(word(to - 1) && word(to));
}

/** Every match in one run of text, as [from, to] pairs. */
export function findInText(text: string, pattern: RegExp, wholeWord: boolean): [number, number][] {
  const out: [number, number][] = [];
  pattern.lastIndex = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    const to = m.index + m[0].length;
    if (to === m.index) { pattern.lastIndex++; continue; }
    if (!wholeWord || isWholeWord(text, m.index, to)) out.push([m.index, to]);
  }
  return out;
}

// Elements that start a new run of text. A match may cross bold, links and
// coloured code, which are all inside one of these, and never goes between two.
const BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,td,th,pre,blockquote,dt,dd,div,section';
// Diagrams are drawings: a text highlight does not paint inside an SVG, so
// counting a match there would count one nobody can see.
const SKIP = 'svg,script,style';

/** The same ceiling the editor's own match count has. */
export const RENDERED_MATCH_CAP = 5000;

/** Every match under `root`, in reading order. */
export function findInRendered(root: Element, find: LiveFind): { ranges: Range[]; capped: boolean } {
  const ranges: Range[] = [];
  const pattern = findPattern(find);
  if (!pattern) return { ranges, capped: false };

  let nodes: Text[] = [];
  let block: Element | null = null;
  let capped = false;
  const flush = () => {
    if (nodes.length === 0 || capped) { nodes = []; return; }
    const starts: number[] = [];
    let text = '';
    for (const n of nodes) { starts.push(text.length); text += n.data; }
    let i = 0;
    for (const [from, to] of findInText(text, pattern, find.wholeWord)) {
      if (ranges.length >= RENDERED_MATCH_CAP) { capped = true; break; }
      while (i + 1 < nodes.length && starts[i + 1] <= from) i++;
      let j = i;
      while (j + 1 < nodes.length && starts[j + 1] < to) j++;
      const range = document.createRange();
      range.setStart(nodes[i], from - starts[i]);
      range.setEnd(nodes[j], to - starts[j]);
      ranges.push(range);
    }
    nodes = [];
  };

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (!parent || parent.closest(SKIP)) continue;
    const owner = parent.closest(BLOCKS);
    if (owner !== block) { flush(); block = owner; }
    nodes.push(n as Text);
  }
  flush();
  return { ranges, capped };
}

const NAME = 'preview-match'; // painted by ::highlight(preview-match) in index.css

export function paintMatches(ranges: Range[]): void {
  if (typeof Highlight === 'undefined') return;
  if (ranges.length === 0) CSS.highlights.delete(NAME);
  else CSS.highlights.set(NAME, new Highlight(...ranges));
}
