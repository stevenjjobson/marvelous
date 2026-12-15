// The editor's search, applied to rendered text.
//
// Preview and Split show the document with its markdown turned into a page, so
// CodeMirror's own highlighter has nothing to mark there. This finds the same
// search in the text a reader sees and paints it with the CSS Custom Highlight
// API, which colours ranges without touching the DOM react-markdown owns.

import { EditorState } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';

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

/** Every match in one run of text, as [from, to] pairs. CodeMirror does the
 *  searching, so the page marks exactly what the editor would. */
export function findInText(text: string, query: SearchQuery): [number, number][] {
  const out: [number, number][] = [];
  const cursor = query.getCursor(EditorState.create({ doc: text })) as Iterator<{ from: number; to: number }>;
  for (let step = cursor.next(); !step.done; step = cursor.next()) {
    const { from, to } = step.value;
    if (from !== to) out.push([from, to]); // a regexp can match nothing at all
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
  const query = new SearchQuery(find);
  if (!query.valid) return { ranges, capped: false };

  let nodes: Text[] = [];
  let block: Element | null = null;
  let capped = false;
  const flush = () => {
    if (nodes.length === 0 || capped) { nodes = []; return; }
    const starts: number[] = [];
    let text = '';
    for (const n of nodes) { starts.push(text.length); text += n.data; }
    // A wrapped source line reads as one line on the page, so there a line
    // break is a space. In a code block it is a line break.
    if (!block?.closest('pre')) text = text.replace(/\n/g, ' ');
    let i = 0;
    for (const [from, to] of findInText(text, query)) {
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
