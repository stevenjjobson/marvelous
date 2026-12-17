import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { getSearchQuery, searchPanelOpen } from '@codemirror/search';
import { syntaxTree, forceParsing } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { knownMermaidHeight, pickMermaidTheme } from '../../lib/mermaid-render';
import { knownWidgetHeight } from '../../lib/widget-heights';
import { isBlocked } from '../../lib/remote-images';
import { classifySourceLine } from '../../lib/markdown-line';
import { useAppStore } from '../../stores/appStore';
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';
import { diffLinesField } from './diffField';

/**
 * Layout-true minimap. Replaces @replit/codemirror-minimap, whose canvas is
 * drawn in DOC-LINE space while its overlay tracks SCROLL-PIXEL space — two
 * coordinate systems that disagree whenever lines wrap, ranges are hidden,
 * or widgets add height (measured: permanently offset on real files).
 *
 * OWN LAYOUT MODEL (see buildLayout). CodeMirror will not measure DOM it does
 * not render, and it renders only near the viewport — so every height it
 * reports for off-screen content is an estimate that silently becomes a
 * measurement when scrolling arrives. Drawing from those numbers meant the
 * panel's picture below the reader was always provisional. The panel now
 * computes layout for itself from things true everywhere: monospace wrap
 * arithmetic for text, and rendered FACTS for objects (prewarmed diagram SVGs,
 * decoded images, measured tables), with labeled placeholders that converge as
 * background renders land and dispatch layoutFactsEffect.
 *
 * CodeMirror is reconciled with at LINE granularity only: the overlay and
 * click/drag map panel-y <-> line number <-> editor scroll position. The two
 * layout models may disagree about pixel heights; no interaction can land on
 * the wrong line.
 *
 * FIXED DENSITY, SCROLLING PANEL. The scale comes from the mode's target
 * pixels-per-line (MODE_ROW_PX), not from the document's length; the panel
 * shows a window onto the document, and a document that already fits still
 * expands to fill the panel.
 *
 * Draw paths are split for cost: the bar canvas repaints on doc/geometry
 * changes (debounced while typing), on scroll (the visible window moved), on
 * layout facts landing, and on theme switches (data-theme observer — colors
 * resolve at draw). Scroll repaints stay cheap because the render lives in an
 * offscreen band the visible panel is blitted from, off-band rows are culled
 * before any canvas work, and token spans are cached against the syntax tree
 * that produced them.
 */

/** Fidelity modes the toolbar's Map button cycles through, in cycle order.
 *  'off' is IN the cycle so the button still hides the panel; the others buy
 *  detail with horizontal room.
 *
 *  The governing number is px-per-column: the panel maps COLS columns across
 *  its drawable width. 'silhouette' resolves 0.66px per character — under a
 *  pixel, which is why it merges words into run bars rather than pretending to
 *  draw characters. The per-character modes widen to about 1px per column,
 *  which is what VS Code's minimap runs at.
 *
 *  Width is NOT a glyph-legibility threshold, though an earlier revision of
 *  this file assumed it was and over-provisioned accordingly. That assumption
 *  belonged to a design that rasterized each glyph at its final ~2px size,
 *  where too little width genuinely destroyed the shape. The atlas now renders
 *  at ATLAS_PX and downsamples, which averages real coverage and degrades
 *  smoothly well under 1px. What width actually buys is horizontal RESOLUTION
 *  — whether the gap between two words survives — so detail and glyph want the
 *  same room, and cycling between them no longer reflows the editor.
 *
 *  The other knob is COLS: fewer columns across the same width raises
 *  px-per-column, at the cost of clipping long lines earlier. */
export const MINIMAP_MODES = ['off', 'silhouette', 'detail', 'glyph'] as const;
export type MinimapMode = (typeof MINIMAP_MODES)[number];

/** Columns mapped across the drawable width, shared by every mode. */
const COLS = 110;
const MODE_WIDTH: Record<MinimapMode, number> = {
  off: 0,
  silhouette: 84,  // ~0.66px/col — sub-pixel; word RUNS, not characters
  detail: 120,     // ~0.99px/col — a mark per column, VS Code's own density
  glyph: 120,      // same width: downsampled glyphs need no more room than marks
};

/** Horizontal room the minimap column occupies at a pane's right edge (panel
 *  + reserved padding gap), or the plain inset when it is off. Exported so
 *  chrome that must CLEAR the minimap (the floating editor toolbar) derives
 *  from the same fact instead of hardcoding a twin. */
export function minimapClearancePx(mode: MinimapMode): number {
  return mode === 'off' ? 8 : MODE_WIDTH[mode] + 12;
}
const GUTTER_W = 4;

/** Dispatched when a background render makes a layout FACT newly knowable — a
 *  prewarmed diagram, a decoded image, a measured table. Lives here (not in
 *  MarkdownEditor) purely for import direction: the editor already imports the
 *  minimap, and both the live-preview block field and this panel's own layout
 *  react to it. */
export const layoutFactsEffect = StateEffect.define<null>();

// ── Syntax coloring ──
// Emits short KEYS rather than CSS classes, so the draw can resolve each to a
// concrete color once per repaint (canvas cannot use var() strings). The tag
// groupings deliberately mirror markdownHighlightStyle in MarkdownEditor —
// same tags, same CSS variables — so the minimap's palette IS the editor's
// palette and the panel reads as a scaled-down copy of the page rather than a
// separate coloring of it.
const TOKEN_KEYS = tagHighlighter([
  { tag: [t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], class: 'head' },
  { tag: [t.link, t.url], class: 'link' },
  { tag: t.monospace, class: 'mono' },
  { tag: t.keyword, class: 'kw' },
  { tag: [t.string, t.special(t.string)], class: 'str' },
  { tag: [t.lineComment, t.blockComment], class: 'cmt' },
  { tag: [t.number, t.bool, t.atom, t.null], class: 'num' },
  { tag: [t.typeName, t.className, t.namespace], class: 'type' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], class: 'fn' },
  { tag: [t.variableName, t.propertyName], class: 'var' },
  { tag: t.operator, class: 'op' },
]);

/** Time budget for pulling the parser ahead of the viewport. The minimap draws
 *  the WHOLE document but CodeMirror only parses lazily around what is on
 *  screen, so without this the colored region would stop wherever the user has
 *  scrolled. Bounded and fail-soft: whatever is parsed gets colored, the rest
 *  falls back to the flat prose fill, and successive repaints advance it. */
const PARSE_BUDGET_MS = 8;

/** Idle-time continuation for an incomplete parse. requestIdleCallback runs
 *  only when the main thread is otherwise free, so the frontier advances
 *  between interactions instead of competing with them; the timeout fallback
 *  keeps Safari converging too. */
function whenIdle(fn: () => void): number {
  const ric = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  return ric ? ric(fn, { timeout: 500 }) : window.setTimeout(fn, 60);
}

/** Above this, syntax coloring is skipped and the flat prose fill stands.
 *  Two reasons, and the visual one binds first: past roughly a thousand lines
 *  a document line occupies under a pixel of panel, so adjacent token colors
 *  average into a single muddy wash that carries no information. The tree walk
 *  also allocates a span per token, which is real GC pressure at this size for
 *  a picture nobody can read. Structure (headings, code blocks, tables) still
 *  draws — that channel survives at any scale. */
const SYNTAX_MAX_LINES = 5000;

interface TokenSpan { from: number; to: number; color: string }

/** The panel's own layout: panel-space y of each line start (1-based; the
 *  lines+1 slot is the document's total height), plus the effective row pitch
 *  after any short-document fit expansion. */
interface DocLayout { top: Float64Array; totalH: number; rowPx: number }

const NL = String.fromCharCode(10);

// BLOCK-SHAPE patterns shared by the layout model, the band prescan and the
// semantic draw — one definition so the three passes cannot drift on what
// counts as a fence, a table row or an image line.
//
// LINE-PREFIX classification — heading, quote, list, task — is a different
// concern and lives in lib/markdown-line. It moved there because the live
// preview's decoration builder needs the same answers and cannot import this
// module (MarkdownEditor imports minimap, not the reverse), and because the
// draw pass below had grown its own private copies of all four.
const FENCE_RE = /^\s*(```|~~~)/;
const MERMAID_RE = /^\s*(```|~~~)\s*mermaid/i;
const TABLE_RE = /^\s*\|/;
const IMG_RE = /!\[[^\]]*\]\(([^)]+)\)/;

/** Floor under any column count. A divisor that reaches zero yields Infinity
 *  rows, which propagates through the `top` prefix sum as NaN and degrades the
 *  binary search behind lineAtPanelY — so the failure lands on the click and
 *  drag contract this panel promises, not merely on its fidelity. Clamped at
 *  construction so no division site has to defend itself. */
const MIN_COLS = 20;

/** `.cm-lp-quote`: 3px border + 10px padding. Unlike a list's hanging indent
 *  there is no compensating text-indent, so a quote gives this up on EVERY
 *  row rather than on continuations only. */
const QUOTE_INSET_PX = 13;

/** Rendered line-box height of a live-preview heading as a multiple of a plain
 *  line, indexed 1..6 by level. Derived from `.cm-lp-hline1..6` in
 *  MarkdownEditor's theme — fontSize x lineHeight (1.6x1.3, 1.4x1.3, 1.2x1.3,
 *  1.1x1.35, 1.05x1.4, 1.0x1.4) — each over `.cm-scroller`'s 1.6 base.
 *
 *  A flat 1.5 stood here before. It over-stated every level and inverted the
 *  sign for H3-H6, which render SHORTER than body text rather than half again
 *  as tall — and a heading is the most common structural line in a markdown
 *  document, so the error sat exactly where the panel is meant to be read.
 *
 *  Mirrored rather than imported: MarkdownEditor imports this module, so the
 *  dependency cannot run the other way. It must be updated with that ladder. */
const HEAD_ROW_SCALE = [1, 1.3, 1.14, 0.975, 0.93, 0.92, 0.875];

// ── Line-art classification ──
// Box diagrams inside code fences drew their borders far too heavy: the
// silhouette painted a border run at full row height, and the per-character
// modes painted full-cell marks. Both reached the same fate because the box
// range sits outside the glyph atlas, so even glyph mode falls through to
// marks for these characters — and a hairline box came out a solid slab.
//
// Horizontal strokes now draw as a thin centred rule. Verticals and corners
// keep their column, because a box SIDE genuinely is one column wide.
const isBoxDrawingCode = (c: number) => c >= 0x2500 && c <= 0x257f;
const isHStrokeCode = (c: number) =>
  c === 0x2500 || c === 0x2501 || c === 0x2504 || c === 0x2505 ||
  c === 0x2508 || c === 0x2509 || c === 0x254c || c === 0x254d ||
  c === 0x2550 || c === 0x2574 || c === 0x2576;
/** True when text[from..to) is pure line art — box-drawing plus the ASCII
 *  art set - = _ + — i.e. a border or rule run that should be a hairline. */
const isLineArtRun = (text: string, from: number, to: number): boolean => {
  for (let c = from; c < to; c++) {
    const code = text.charCodeAt(c);
    if (!isBoxDrawingCode(code) && code !== 45 && code !== 61 && code !== 95 && code !== 43) {
      return false;
    }
  }
  return true;
};

// ── Glyph atlas ('glyph' mode) ──
// At ~1.25px per column a glyph is NOT a readable letter, and pretending
// otherwise is the trap. What actually reproduces the look of text is INK
// DENSITY: an 'm' is dark, an 'i' is sparse, a '.' is nearly empty. Rendering
// each character into a cell and letting the rasterizer antialias it down
// captures exactly that, which is why VS Code's minimap reads as prose rather
// than as bars — its characters aren't legible either.
//
// One atlas per (cell, color, font): a strip of printable ASCII blitted per
// character with drawImage, which is cheap enough at these row counts where a
// per-character fillText would not be.
const GLYPH_FIRST = 33;   // '!' — space is skipped by the caller
const GLYPH_LAST = 126;   // '~'
const GLYPH_N = GLYPH_LAST - GLYPH_FIRST + 1;
/** Below this row height the cell has too few device pixels to carry density,
 *  and glyph mode falls back to detail's per-character marks for that row. */
const GLYPH_MIN_H = 2;
/** Safety bound on how many visual rows one wrapped doc line is dealt across.
 *  A pathological single-line document (minified JSON, a giant table row)
 *  would otherwise turn one drawRuns call into thousands of blits. */
const MAX_WRAP_ROWS = 64;
/** Floor on the drawn height of a rendered OBJECT — diagram, table, math
 *  block, image. Their true extent can scale to a couple of pixels on a long
 *  document, at which point the pictogram degrades to a smudge and the object
 *  stops being findable, which is the one job it has. Drawing to a floor can
 *  overlap a neighbouring line by a pixel or two; being locatable is worth
 *  more than that at this scale. */
const MIN_OBJECT_H = 7;
/** Minimum spacing between a table's grid rules. Rules closer than this stop
 *  reading as a grid and alias into a hatch — a 0.75px line at a fractional
 *  coordinate is drawn as two grey half-pixels, and a dense run of them moires.
 *  Denser grids are SUBSAMPLED rather than dropped: "many columns" still shows,
 *  it just stops claiming an exact count it cannot render. */
const MIN_RULE_GAP = 3;
/** How many panel-heights the offscreen band covers. Bigger means fewer
 *  re-renders while scrolling, at proportionally more memory; three keeps a
 *  screenful either side of the window, which absorbs ordinary scrolling. */
const BAND_PANELS = 3;
/** Hard ceiling on the band's height. Browsers reject canvases past ~32k px
 *  in a dimension, and a long document at fixed density passes that easily. */
const MAX_BAND_PX = 8000;
/** Rasterization size for the atlas. Deliberately comfortable rather than
 *  minimap-sized: asking the font rasterizer for a ~2px glyph saturates its
 *  cell and bleeds into its neighbours, which erases the very spacing that
 *  makes text look like text. Rendering big and letting drawImage downsample
 *  is what produces clean per-character ink density.
 *
 *  Crucially the blit scales each axis INDEPENDENTLY, so column width no
 *  longer constrains glyph height — the cell is squashed to whatever the row
 *  provides, exactly as VS Code's minimap does. Preserving the font's aspect
 *  ratio was never the goal; filling the cell with representative ink is. */
const ATLAS_PX = 16;
interface GlyphAtlas { canvas: HTMLCanvasElement; cellW: number; cellH: number }
// Keyed by (color, font) ONLY — scale is applied at blit time, so a document
// resize or a scroll cannot invalidate these.
const ATLAS_CACHE = new Map<string, GlyphAtlas>();
const ATLAS_CACHE_MAX = 48;

function glyphAtlas(color: string, font: string): GlyphAtlas {
  const key = `${color}|${font}`;
  const hit = ATLAS_CACHE.get(key);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  const spec = `${ATLAS_PX}px ${font}`;
  const probe = document.createElement('canvas').getContext('2d');
  let adv = ATLAS_PX * 0.6;
  if (probe) {
    probe.font = spec;
    // Fail-soft on a font string the canvas rejects: an unset `font` silently
    // keeps 10px sans-serif, and measuring is how that gets caught rather than
    // producing an atlas whose cells overlap.
    const m = probe.measureText('M').width;
    if (m > 0) adv = m;
  }
  const cellW = Math.max(2, Math.ceil(adv));
  const cellH = Math.max(2, Math.ceil(ATLAS_PX * 1.35));
  canvas.width = cellW * GLYPH_N;
  canvas.height = cellH;
  const c = canvas.getContext('2d');
  if (c) {
    c.font = spec;
    c.fillStyle = color;
    c.textBaseline = 'alphabetic';
    const baseline = Math.round(cellH * 0.78);
    for (let i = 0; i < GLYPH_N; i++) {
      c.fillText(String.fromCharCode(GLYPH_FIRST + i), i * cellW, baseline);
    }
  }
  // Plain FIFO eviction — one entry per token color per theme, so the working
  // set is small and recency tracking would cost more than it saves.
  if (ATLAS_CACHE.size >= ATLAS_CACHE_MAX) {
    const oldest = ATLAS_CACHE.keys().next().value;
    if (oldest !== undefined) ATLAS_CACHE.delete(oldest);
  }
  const atlas = { canvas, cellW, cellH };
  ATLAS_CACHE.set(key, atlas);
  return atlas;
}

const MAX_SCALE = 0.25; // tiny docs: don't blow bars up past 1/4 of real size

/** Panel pixels per editor line, per mode — the scale is now FIXED by the
 *  density each mode needs rather than by how long the document happens to be.
 *  These are the thresholds the modes were built against: glyph density needs
 *  GLYPH_MIN_H before a character carries any ink variation, detail marks need
 *  enough room not to fuse, and silhouette bars stay legible at 2px.
 *
 *  Always-fit was the previous rule, and it meant a long document compressed
 *  until every line was a fraction of a pixel — no amount of per-character work
 *  survives that. Holding density constant and SCROLLING the panel is what VS
 *  Code does, and it also bounds the draw to one panel's worth of lines instead
 *  of the whole file. */
const MODE_ROW_PX: Record<MinimapMode, number> = {
  off: 0,
  silhouette: 2,
  detail: 2.5,
  glyph: 3,
};
const MAX_LINES = 20000; // beyond this, bars are skipped (overlay still works)
const TYPING_DEBOUNCE_MS = 120;
const SEARCH_LANE_W = 4; // right-edge tick lane (diff owns the left strip)
/** Cap on marked LINES (not matches — several matches on one line share a
 *  tick). Bounds the per-repaint cursor walk. When it bites, the rest of the
 *  lane is drawn dotted rather than left blank: an empty lane reads as "no
 *  matches below here", which is the one thing the cap cannot claim. */
const MAX_SEARCH_TICKS = 2000;
const MAX_SEARCH_STEPS = 10000; // absolute cursor-step cap — pathological regexps

export interface MinimapSpec {
  /** 1-based doc lines to mark changed (diff view). */
  changed?: ReadonlySet<number>;
  /** CSS custom property for the changed-line color, resolved at draw time
   *  (canvas can't use var() strings) so theme switches repaint correctly. */
  colorVar?: string;
  /** Fidelity mode. Fixes the panel width and the text-drawing strategy for
   *  the life of this extension — callers construct one per mode. */
  mode?: Exclude<MinimapMode, 'off'>;
  /** Whether the host editor renders live-preview widgets (tables, diagrams,
   *  images as objects). Decides whether the panel's own layout model sizes
   *  those blocks as rendered objects or as raw source lines. */
  livePreview?: boolean;
}

export function layoutMinimap(spec: MinimapSpec = {}): Extension {
  const changed = spec.changed ?? new Set<number>();
  const colorVar = spec.colorVar ?? '--color-accent';
  const mode = spec.mode ?? 'silhouette';
  const livePreview = spec.livePreview ?? false;
  const panelWidth = MODE_WIDTH[mode];
  // At >=1px per column a character is its own visible mark; below that the
  // rasterizer merges neighbours regardless, so runs are the honest primitive.
  const useGlyphs = mode === 'glyph';
  const perChar = mode === 'detail' || useGlyphs;
  // Structural objects — tables, diagrams, math blocks, images — always draw
  // their PICTOGRAM, in every mode. An earlier revision tried to draw their
  // source as characters in glyph mode, gated on a "is this a rendered widget?"
  // heuristic inferred from block height. The heuristic was a proxy for a fact
  // it could not see and misread it twice: a mermaid fence whose widget height
  // lands on a different line than its delimiter, and a table in edit mode
  // where no widget exists at all.
  //
  // The premise was wrong anyway. These objects mean their SHAPE at this scale.
  // A 14-column table's source is fourteen 8-character cells at roughly a pixel
  // each — noise, not text — while its grid says "wide table" instantly. Prose
  // is the only content whose characters survive being shrunk this far, and
  // prose is what the per-character modes are for.

  // Reserve the panel's width via CM's own attribute system — CM rewrites
  // contentDOM's style attribute during updates, so a hand-set inline
  // padding survives only on quiet views (it held in the static diff panes
  // and was wiped in live/edit). contentAttributes merges persistently.
  const reserveWidth = EditorView.contentAttributes.of({
    style: `padding-right: ${minimapClearancePx(mode)}px`,
  });

  const plugin = ViewPlugin.fromClass(
    class {
      panel = document.createElement('div');
      canvas = document.createElement('canvas');
      overlay = document.createElement('div');
      rafBars = 0;
      rafOverlay = 0;
      typingTimer = 0;
      /** How far the parser had reached at the last repaint, so an incomplete
       *  parse can be nudged forward without spinning when it cannot advance. */
      parsedTo = -1;
      idleTimer = 0;
      /** Token spans, cached against the syntax tree that produced them. The
       *  panel repaints on every scroll frame now, and re-walking the tree at
       *  that rate is the one cost that would actually be felt. Lezer hands
       *  back the same Tree object until the parse advances, so identity is a
       *  sound cache key; a theme change clears it (colors are baked in). */
      spansTree: unknown = null;
      spansCache: TokenSpan[] = [];
      /** The panel's OWN layout model — see buildLayout. */
      layoutCache: DocLayout | null = null;
      layoutDirty = true;
      layoutEpoch = 0;
      /** Offscreen band: the rendered strip the visible panel is cut from. */
      band: HTMLCanvasElement | null = null;
      bandTop = 0;
      bandSig = '';
      /** Bumped whenever the band's CONTENT (not its geometry) is invalidated
       *  — a document edit, a theme switch, new diff or search state. */
      bandEpoch = 0;
      themeObserver: MutationObserver;
      drag: { grabOffset: number } | null = null;
      view: EditorView;

      constructor(view: EditorView) {
        this.view = view;
        this.panel.style.cssText =
          `position:absolute;top:0;right:0;bottom:0;width:${panelWidth}px;z-index:5;` +
          'cursor:pointer;background:var(--color-bg-editor);' +
          'border-left:1px solid var(--color-border);contain:strict;user-select:none;';
        this.canvas.style.cssText = 'width:100%;height:100%;display:block;';
        this.overlay.style.cssText =
          'position:absolute;left:0;right:0;pointer-events:none;border-radius:2px;' +
          'background:color-mix(in srgb, var(--color-text-primary) 10%, transparent);' +
          'border:1px solid color-mix(in srgb, var(--color-text-primary) 20%, transparent);';
        this.panel.appendChild(this.canvas);
        this.panel.appendChild(this.overlay);
        view.dom.appendChild(this.panel); // .cm-editor is position:relative
        view.scrollDOM.addEventListener('scroll', this.onScroll);
        this.panel.addEventListener('mousedown', this.onMouseDown);
        this.panel.addEventListener('wheel', this.onWheel, { passive: false });
        window.addEventListener('mousemove', this.onMouseMove);
        window.addEventListener('mouseup', this.onMouseUp);
        // Colors resolve at draw time; a theme switch changes them without
        // any CM update, so watch the root's data-theme attribute.
        this.themeObserver = new MutationObserver(() => {
          this.spansTree = null; // colors are baked into the cached spans
          this.invalidateBand();
          this.scheduleBars(false);
        });
        this.themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-theme'],
        });
        this.scheduleBars(false);
        // Line heights are not measured yet when the plugin is constructed, so
        // that first draw runs on estimates — which is why the per-character
        // modes only looked right after some later re-render. Redraw once
        // CodeMirror's measure phase has real geometry.
        view.requestMeasure({ read: () => null, write: () => this.scheduleBars(false) });
      }

      /** Discard the cached band. Called for everything that changes what the
       *  band DEPICTS; deliberately NOT called on scroll, which changes only
       *  which part of it is on screen — that is the whole saving. */
      invalidateBand() {
        this.bandEpoch++;
        this.layoutDirty = true;
      }

      update(u: ViewUpdate) {
        if (u.docChanged) {
          this.parsedTo = -1; // new content — the parse frontier is meaningless
          this.spansTree = null;
          this.invalidateBand();
          this.scheduleBars(true); // debounce while typing
        }
        // Measured heights replacing estimates moves every row below them.
        // DEBOUNCED: an asynchronously-rendered widget (mermaid) reports its
        // height as a geometry change, and repainting synchronously on each
        // report puts the minimap back in the measure cycle the widget is
        // still trying to settle in. Coalescing lets the widgets finish first.
        else if (u.geometryChanged) { this.invalidateBand(); this.scheduleBars(true); }
        else {
          const dl = this.diffLinesDelta(u);
          if (dl === 'first') { this.invalidateBand(); this.scheduleBars(false); } // compare-open bands, no lag
          else if (dl === 'later') { this.invalidateBand(); this.scheduleBars(true); } // per-keystroke redispatch — debounce
          else if (u.transactions.some((tr) => tr.effects.some((e) => e.is(layoutFactsEffect)))) {
            // A background render (diagram, image, table) turned a placeholder
            // into a fact — fold it into the layout without waiting for input.
            this.invalidateBand();
            this.scheduleBars(false);
          }
          else if (this.searchStateChanged(u)) { this.invalidateBand(); this.scheduleBars(false); }
          else if (u.viewportChanged) this.scheduleOverlay();
        }
      }

      /** Pure setDiffLines dispatches change none of doc/geometry/viewport —
       *  detect them by field-value identity (the field returns a fresh
       *  object exactly when the effect lands; doc-changed transactions are
       *  consumed by the first branch above). 'first' = the initial
       *  delivery after compare open (repaint immediately); 'later' rides
       *  the typing debounce, which the field's advisory-staleness contract
       *  licenses. */
      diffLinesDelta(u: ViewUpdate): 'first' | 'later' | null {
        try {
          const was = u.startState.field(diffLinesField, false);
          const is = u.state.field(diffLinesField, false);
          if (was === is || !is) return null;
          return !was || was.lines.size === 0 ? 'first' : 'later';
        } catch {
          return null; // fail-soft — never break the editor
        }
      }

      /** Search transactions (query edits, panel toggle, findNext moving the
       *  selection) change none of doc/geometry/viewport — detect them here.
       *  Gated on panel-open: getSearchQuery falls back to a selection-derived
       *  defaultQuery when the search field is absent, which must never drive
       *  repaints (ordinary editing stays zero-cost). */
      searchStateChanged(u: ViewUpdate): boolean {
        try {
          const was = searchPanelOpen(u.startState);
          const is = searchPanelOpen(u.state);
          if (was !== is) return true; // wash and dim appear/vanish with the panel
          const q0 = getSearchQuery(u.startState);
          const q1 = getSearchQuery(u.state);
          if (!q0.eq(q1)) return true; // the query moved — the ticks follow it
          // Selection moves only matter while a query is ACTIVE: the wash
          // follows findNext with the panel open, and with it closed the
          // selection can still flip a fieldless view's derived query.
          // Ordinary editing still costs nothing.
          if (u.selectionSet && (is || q1.search.length > 0)) return true;
          return false;
        } catch {
          return false; // fail-soft — never white-screen the editor
        }
      }

      /** Build the panel's own layout: a panel-space y for every line start.
       *
       *  This exists because CodeMirror will not measure DOM it does not
       *  render, and it renders only near the viewport — so every height it
       *  reports for off-screen content is an estimate, and a panel drawn from
       *  those estimates visibly re-renders whenever scrolling turns one into a
       *  measurement. The panel therefore computes layout for itself, from
       *  things that are true everywhere:
       *
       *  - TEXT needs no rendering at all. The editor font is monospace, so a
       *    wrapped line's visual rows are arithmetic: ceil(chars / columns)
       *    against the editor's real character width and content width.
       *  - OBJECTS use rendered facts: a prewarmed diagram's SVG height, a
       *    decoded image's scaled height, a measured table. Until a fact
       *    exists, a labeled placeholder stands in, and layoutFactsEffect
       *    rebuilds this model the moment the background render lands — the
       *    panel CONVERGES on truth instead of waiting for the reader.
       *
       *  CodeMirror is reconciled with only at LINE granularity — the overlay
       *  and click/drag map panel-y <-> line number <-> editor scroll — so the
       *  two layout models can disagree about pixel heights without any
       *  interaction landing on the wrong line. */
      buildLayout(): DocLayout {
        const view = this.view;
        const doc = view.state.doc;
        const H = Math.max(this.panel.clientHeight, 1);
        const baseRow = MODE_ROW_PX[mode];
        const lineHpx = Math.max(view.defaultLineHeight, 1);
        const pxScale = baseRow / lineHpx; // measured editor px -> panel px
        const charW = Math.max(view.defaultCharacterWidth, 1);
        const contentW = Math.max(80, view.contentDOM.clientWidth - minimapClearancePx(mode) - 16);
        const wrapCols = Math.max(MIN_COLS, Math.floor(contentW / charW));
        const quoteInsetCols = Math.ceil(QUOTE_INSET_PX / charW);
        const bucket = pickMermaidTheme(useAppStore.getState().theme);

        // Per-line heights in panel px, then prefix-summed into tops.
        const hRow = new Float64Array(doc.lines + 2);
        if (doc.lines > MAX_LINES) {
          // Beyond the draw cap the panel is blank anyway — a uniform model
          // keeps the overlay and click mapping functional at near-zero cost.
          hRow.fill(baseRow, 1, doc.lines + 1);
        } else {
          let inFence = false;
          let mermaidFence = false;
          let fenceStart = 0;
          const fenceBuf: string[] = [];
          let inFM = false;
          let tableStart = 0;
          const tableBuf: string[] = [];
          const closeTable = () => {
            if (!tableBuf.length) return;
            const n = tableBuf.length;
            let px = n * baseRow; // raw source: one row per line
            if (livePreview) {
              const known = knownWidgetHeight(`table|${tableBuf.join(NL)}`);
              // A rendered table is modestly taller than its source until the
              // real height is measured on first sight.
              px = known ? known * pxScale : n * baseRow * 1.3;
            }
            const per = px / n;
            for (let l = 0; l < n; l++) hRow[tableStart + l] = per;
            tableBuf.length = 0;
          };
          let i = 0;
          for (const text of doc.iterLines()) {
            i++;
            const isDelim = FENCE_RE.test(text);
            if (isDelim || inFence) {
              closeTable();
              if (isDelim && !inFence) {
                inFence = true;
                mermaidFence = MERMAID_RE.test(text);
                fenceStart = i;
                fenceBuf.length = 0;
                hRow[i] = mermaidFence && livePreview ? 0 : baseRow; // mermaid filled at close
                continue;
              }
              if (isDelim && inFence) {
                inFence = false;
                if (mermaidFence && livePreview) {
                  const known = knownMermaidHeight(bucket, fenceBuf.join(NL));
                  // Placeholder until the prewarm supplies the fact; the
                  // effect-driven rebuild swaps it for truth.
                  hRow[fenceStart] = known ? known * pxScale : baseRow * 8;
                  hRow[i] = 0;
                } else {
                  hRow[i] = baseRow;
                }
                mermaidFence = false;
                continue;
              }
              // Interior fence line.
              if (mermaidFence && livePreview) { fenceBuf.push(text); hRow[i] = 0; }
              else hRow[i] = baseRow; // code does not wrap
              continue;
            }
            if (i === 1 && text.trim() === '---') { inFM = true; hRow[i] = baseRow; continue; }
            if (inFM) { if (text.trim() === '---') inFM = false; hRow[i] = baseRow; continue; }
            if (TABLE_RE.test(text)) {
              if (!tableBuf.length) tableStart = i;
              tableBuf.push(text);
              continue;
            }
            closeTable();
            const imgM = IMG_RE.exec(text);
            if (imgM && livePreview) {
              const known = knownWidgetHeight(`img|${imgM[1]}`);
              hRow[i] = isBlocked(imgM[1]) ? baseRow * 1.5 : (known ? known * pxScale : baseRow * 6) + baseRow;
              continue;
            }
            // Row count from the line's OWN geometry rather than one uniform
            // width. The hanging indent pairs padding-left with a negative
            // text-indent, so the FIRST row keeps the full width and only the
            // continuations are inset — charging the hang to row 1 as well
            // would report a one-row list item, the commonest list line there
            // is, as two. A quote has no such compensation and loses its inset
            // on every row, which is why colsRest derives from colsFirst.
            const facts = classifySourceLine(text);
            const colsFirst = Math.max(
              MIN_COLS,
              wrapCols - (livePreview && facts.kind === 'quote' ? quoteInsetCols : 0),
            );
            const colsRest = Math.max(MIN_COLS, colsFirst - (livePreview ? facts.hangCh : 0));
            const rows = Math.min(
              MAX_WRAP_ROWS,
              1 + Math.ceil(Math.max(0, text.length - colsFirst) / colsRest),
            );
            const headingScale = livePreview && facts.headingLevel
              ? HEAD_ROW_SCALE[facts.headingLevel]
              : 1;
            hRow[i] = rows * baseRow * headingScale;
          }
          closeTable();
        }

        const top = new Float64Array(doc.lines + 2);
        let y = 0;
        for (let l = 1; l <= doc.lines + 1; l++) { top[l] = y; y += hRow[l]; }
        let totalH = y;
        let rowPx = baseRow;
        // A short document still expands to fill the panel, capped so tiny
        // files do not blow up past a quarter of real size.
        if (totalH > 0 && totalH < H) {
          const scale = Math.min(H / totalH, (MAX_SCALE * lineHpx) / baseRow);
          if (scale > 1) {
            for (let l = 1; l <= doc.lines + 1; l++) top[l] *= scale;
            totalH *= scale;
            rowPx *= scale;
          }
        }
        return { top, totalH, rowPx };
      }

      layout(): DocLayout {
        if (!this.layoutCache || this.layoutDirty) {
          this.layoutCache = this.buildLayout();
          this.layoutDirty = false;
          this.layoutEpoch++;
        }
        return this.layoutCache;
      }

      /** Panel window + overlay, from the layout model. Reconciles with the
       *  editor at line granularity: the top/bottom VISIBLE lines come from
       *  CodeMirror (the one thing it always knows), their panel positions
       *  from our layout, and the window is placed so the overlay sits at the
       *  scroll fraction — top of doc at the top, bottom at the bottom, always
       *  fully on-panel in between. */
      viewWindow(): { origin: number; overlayTop: number; overlayH: number } {
        const lay = this.layout();
        const H = Math.max(this.panel.clientHeight, 1);
        const { scrollDOM } = this.view;
        const doc = this.view.state.doc;
        // Fixed-height overlay. Under fixed density the viewport covers a
        // constant panel span by construction (clientHeight at rowPx per
        // line), so a varying box would only be reporting where this layout
        // model and CodeMirror's disagree — noise, not information, and it
        // read as the overlay "breathing" whenever an object crossed the
        // viewport edge. Only the TOP edge tracks the document: interpolated
        // within the top visible line so motion stays smooth through objects.
        let oTop = 0;
        try {
          const tb = this.view.lineBlockAtHeight(scrollDOM.scrollTop);
          // Interpolate across the block's FULL line range, not just its first
          // line. A rendered table is one CodeMirror block spanning all its
          // rows, while this layout distributes the table's height across
          // those rows (the grid's row rules need the per-line tops) — so a
          // first-line-only mapping crawled through a fraction of the table
          // and then jumped when the block scrolled past. For ordinary
          // one-line blocks lEnd === lStart and this reduces to the same
          // arithmetic as before. Mermaid never showed it because its whole
          // height sits on the opening line.
          const lStart = doc.lineAt(Math.min(tb.from, doc.length)).number;
          const lEnd = Math.min(doc.lines, doc.lineAt(Math.min(tb.to, doc.length)).number);
          const fTop = tb.height > 0
            ? Math.min(1, Math.max(0, (scrollDOM.scrollTop - tb.top) / tb.height)) : 0;
          const spanTop = (lay.top[lEnd + 1] ?? lay.totalH) - (lay.top[lStart] ?? 0);
          oTop = (lay.top[lStart] ?? 0) + fTop * spanTop;
        } catch { /* fail-soft: overlay pinned to top */ }
        const lineHpx = Math.max(this.view.defaultLineHeight, 1);
        const oH = Math.max(12, Math.min(H, scrollDOM.clientHeight * (lay.rowPx / lineHpx)));
        if (lay.totalH <= H) return { origin: 0, overlayTop: oTop, overlayH: oH };
        const max = scrollDOM.scrollHeight - scrollDOM.clientHeight;
        const frac = max > 0 ? Math.min(1, Math.max(0, scrollDOM.scrollTop / max)) : 0;
        const origin = Math.max(0, Math.min(oTop - frac * (H - oH), lay.totalH - H));
        return { origin, overlayTop: oTop - origin, overlayH: oH };
      }

      /** The line whose panel span contains y. */
      lineAtPanelY(lay: DocLayout, y: number): number {
        const lines = this.view.state.doc.lines;
        let lo = 1;
        let hi = lines;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if ((lay.top[mid] ?? 0) <= y) lo = mid;
          else hi = mid - 1;
        }
        return lo;
      }

      // Scrolling now changes WHICH slice of the document the panel shows, so
      // it needs a repaint and not merely an overlay move. Cheap: the draw is
      // culled to the visible band.
      onScroll = () => {
        this.scheduleOverlay();
        this.scheduleBars(false);
      };

      /** Wheel over the panel scrolls the editor, same as VS Code. Passive is
       *  off so the page behind cannot take the gesture instead. */
      onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const { scrollDOM } = this.view;
        scrollDOM.scrollTop = Math.max(0, Math.min(
          scrollDOM.scrollTop + e.deltaY,
          scrollDOM.scrollHeight - scrollDOM.clientHeight,
        ));
      };

      scheduleOverlay() {
        cancelAnimationFrame(this.rafOverlay);
        this.rafOverlay = requestAnimationFrame(() => this.positionOverlay());
      }

      scheduleBars(debounce: boolean) {
        window.clearTimeout(this.typingTimer);
        if (debounce) {
          this.typingTimer = window.setTimeout(() => this.scheduleBars(false), TYPING_DEBOUNCE_MS);
          this.scheduleOverlay(); // keep the viewport indicator live meanwhile
          return;
        }
        cancelAnimationFrame(this.rafBars);
        this.rafBars = requestAnimationFrame(() => {
          this.drawBars();
          this.positionOverlay();
        });
      }

      positionOverlay() {
        const win = this.viewWindow();
        this.overlay.style.top = `${win.overlayTop}px`;
        this.overlay.style.height = `${win.overlayH}px`;
      }

      /** Paint the visible window. The expensive render goes into an offscreen
       *  BAND covering several panel-heights; scrolling inside that band is a
       *  single blit, which is both far cheaper than re-rendering and free of
       *  the partial-draw flicker a mid-scroll repaint produces. The band is
       *  re-rendered only when the window leaves it, or when the document,
       *  theme, geometry or scale changes. */
      drawBars() {
        const { canvas, panel } = this;
        const H = panel.clientHeight;
        const W = panelWidth;
        if (H === 0) return;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
          canvas.width = Math.round(W * dpr);
          canvas.height = Math.round(H * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);

        const lay = this.layout();
        const origin = this.viewWindow().origin;
        const totalH = Math.max(lay.totalH, H);
        const bandH = Math.max(H, Math.min(totalH, H * BAND_PANELS));
        // Band is capped by the browser's canvas height limit as well as by
        // BAND_PANELS — a tall document must never allocate an invalid canvas.
        const cap = Math.min(bandH, MAX_BAND_PX);
        const wantTop = Math.max(0, Math.min(origin - (cap - H) / 2, totalH - cap));
        const sig = `${W}|${cap}|${dpr}|${this.layoutEpoch}|${this.bandEpoch}`;

        const stale = this.bandSig !== sig ||
          origin < this.bandTop || origin + H > this.bandTop + cap;
        if (stale) {
          if (!this.band) this.band = document.createElement('canvas');
          if (this.band.width !== Math.round(W * dpr) || this.band.height !== Math.round(cap * dpr)) {
            this.band.width = Math.round(W * dpr);
            this.band.height = Math.round(cap * dpr);
          }
          const bctx = this.band.getContext('2d');
          if (!bctx) return;
          bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          bctx.clearRect(0, 0, W, cap);
          this.renderBand(bctx, cap, wantTop);
          this.bandTop = wantTop;
          this.bandSig = sig;
        }
        ctx.drawImage(
          this.band!,
          0, Math.round((origin - this.bandTop) * dpr), Math.round(W * dpr), Math.round(H * dpr),
          0, 0, W, H,
        );
      }

      /** Render `bandH` panel-pixels of the document starting at panel-space
       *  offset `origin`. Identical to the old whole-panel draw — it simply
       *  targets a taller surface at an arbitrary offset. */
      renderBand(ctx: CanvasRenderingContext2D, H: number, origin: number) {
        const { view } = this;
        const W = panelWidth;
        const lay = this.layout();
        const rowPx = lay.rowPx;
        const doc = view.state.doc;
        if (doc.lines > MAX_LINES) return;

        // Resolved once per bar repaint (infrequent), never per scroll frame.
        const style = getComputedStyle(view.dom);
        const textColor = style.color;
        const accent = style.getPropertyValue('--color-accent').trim() || textColor;
        const changeColor = style.getPropertyValue(colorVar).trim() || accent;
        // Search marks: hue alone can't carry a 4px tick, so the channel is
        // built on luminance — warning is the amber family in all 12 themes,
        // bright against every accent and bg (the overview-ruler convention),
        // and while matches show, the texture below is dimmed so the marks
        // win by contrast of context, not color trivia.
        const searchColor = style.getPropertyValue('--color-warning').trim() || accent;
        // Code-block bars render in a syntax tint so code reads as a
        // different MATERIAL than prose (operator ruling 2026-08-01).
        const codeColor = style.getPropertyValue('--color-syntax-string').trim() || accent;

        // The editor's own monospace stack, so the minimap samples the shapes
        // actually on screen rather than a generic fallback.
        const glyphFont = style.getPropertyValue('--font-editor').trim() ||
          getComputedStyle(view.contentDOM).fontFamily || 'monospace';

        // Token palette, resolved once per repaint from the live theme.
        const sv = (name: string, fallback: string) =>
          style.getPropertyValue(name).trim() || fallback;
        const tokenColor: Record<string, string> = {
          head: accent,
          link: sv('--color-info', accent),
          mono: sv('--color-warning', accent),
          kw: sv('--color-syntax-keyword', accent),
          str: sv('--color-syntax-string', accent),
          cmt: sv('--color-syntax-comment', textColor),
          num: sv('--color-syntax-constant', accent),
          type: sv('--color-syntax-type', accent),
          fn: sv('--color-syntax-function', accent),
          var: sv('--color-syntax-variable', textColor),
          op: sv('--color-syntax-operator', textColor),
        };

        // One traversal for the whole document, not one per line: the spans
        // come out sorted by position, so the line loop below consumes them
        // with a moving cursor instead of re-querying the tree 20k times.
        // Advance the parse. This is deliberately OUTSIDE the colouring gate
        // below: the frontier governs whether block widgets exist below the
        // viewport AT ALL, because the live-preview field builds them from the
        // syntax tree. Gating it on SYNTAX_MAX_LINES meant a long document
        // never had its parse pushed, so nothing below the viewport was ever
        // decorated, every block down there kept the height of its raw source,
        // and the panel's picture of the document below the reader stayed
        // wrong. Colour is a bonus; layout correctness is the reason to parse.
        let parsed = syntaxTree(view.state);
        try {
          if (parsed.length < doc.length) {
            forceParsing(view, doc.length, PARSE_BUDGET_MS);
            parsed = syntaxTree(view.state);
          }
        } catch {
          // Fail-soft — an unparseable doc simply keeps whatever it has.
        }

        let spans: TokenSpan[] = [];
        if (doc.lines <= SYNTAX_MAX_LINES) {
          try {
            if (this.spansTree === parsed) {
              spans = this.spansCache;
            } else {
              highlightTree(parsed, TOKEN_KEYS, (from, to, cls) => {
                const color = tokenColor[cls];
                if (color) spans.push({ from, to, color });
              });
              this.spansTree = parsed;
              this.spansCache = spans;
            }
          } catch {
            // Fail-soft: an unparsed doc simply draws uncolored.
          }
        }

        // One frame-sized budget will not reach the end of a long document, and
        // once the view goes idle nothing else triggers a repaint — so both the
        // colour and the widgets below would stop partway down and stay there.
        // Runs on IDLE rather than the typing debounce, so the document
        // converges without ever competing with the editor for a frame. The
        // strict comparison stops it when the parser can make no further
        // progress. Outside the colour gate for the same reason as the parse.
        if (parsed.length < doc.length && parsed.length > this.parsedTo) {
          this.parsedTo = parsed.length;
          window.clearTimeout(this.idleTimer);
          this.idleTimer = whenIdle(() => {
            this.invalidateBand(); // newly parsed region carries new colour
            this.scheduleBars(false);
          });
        }
        let spanCursor = 0;
        // Spans overlapping the line currently being drawn, refreshed by the
        // loop and read by drawRuns.
        let lineSpans: TokenSpan[] = [];
        let lineFrom = 0;
        const colorAt = (pos: number): string | null => {
          for (let j = 0; j < lineSpans.length; j++) {
            if (pos >= lineSpans[j].from && pos < lineSpans[j].to) return lineSpans[j].color;
          }
          return null;
        };

        const left = GUTTER_W + 3;
        const drawable = W - left - 4;
        const charW = drawable / COLS;

        // Changed-line bands under the text runs: full-width translucent
        // wash so diff clusters read at a glance; saturated strip at the
        // left edge on top. Prefer the effect-driven field (diff panes —
        // survives extension-identity stability); spec.changed remains the
        // fallback for field-less views.
        const changedLines = view.state.field(diffLinesField, false)?.lines ?? changed;
        for (const ln of changedLines) {
          if (ln < 1 || ln > doc.lines) continue;
          const y = (lay.top[ln] ?? 0) - origin;
          const h = Math.max(2, (lay.top[ln + 1] ?? lay.totalH) - (lay.top[ln] ?? 0));
          ctx.globalAlpha = 0.16;
          ctx.fillStyle = changeColor;
          ctx.fillRect(GUTTER_W, y, W - GUTTER_W, h);
          ctx.globalAlpha = 1;
          ctx.fillRect(0, y, GUTTER_W, h);
        }

        // Search matches. Ticks render for any ACTIVE query, panel open or
        // closed, so a term handed in by a search result keeps its marks
        // instead of needing Ctrl+F pressed to reveal them. The active-match
        // wash and the texture dim stay tied to the OPEN panel, so a lingering
        // query keeps its lane without fading the document for good.
        //
        // `sel.empty` is what replaces the old panel gate: a view WITHOUT the
        // search field derives its query from the selection, and painting that
        // would light the lane every time someone selected a word. Ported from
        // ForgeNTT e85aa4d, where this lane originally came from Marvelous and
        // the operator hand-test found it invisible without Ctrl+F.
        //
        // The active match gets a full-width wash UNDER the text, same layering
        // as the diff bands; every match collects a tick for the right-edge
        // lane, drawn AFTER the text so dense texture can't bury it. The lane's
        // 4px is free by construction: word runs end at W-4, diff owns the
        // left strip.
        let searchTicks: { y: number; h: number }[] = [];
        // Panel-space y where the walk gave up, or null when it reached the end.
        let searchCappedAt: number | null = null;
        let searchPanelShowing = false;
        try {
          searchPanelShowing = searchPanelOpen(view.state);
          {
            const query = getSearchQuery(view.state);
            const selNow = view.state.selection.main;
            if (query.search.length > 0 && query.valid && (searchPanelShowing || selNow.empty)) {
              const sel = view.state.selection.main;
              const cursor = query.getCursor(view.state) as Iterator<{ from: number; to: number }>;
              let guard = 0;
              let lastLine = 0;
              for (let step = cursor.next(); !step.done; step = cursor.next()) {
                const { from, to } = step.value;
                const ln = doc.lineAt(from).number;
                if (++guard > MAX_SEARCH_STEPS ||
                    (searchTicks.length >= MAX_SEARCH_TICKS && ln !== lastLine)) {
                  searchCappedAt = (lay.top[ln] ?? lay.totalH) - origin;
                  break;
                }
                if (from === to) continue; // zero-length regexp match (a*) — no tick
                const y = (lay.top[ln] ?? 0) - origin;
                const h = Math.max(2, (lay.top[ln + 1] ?? lay.totalH) - (lay.top[ln] ?? 0));
                if (ln !== lastLine) searchTicks.push({ y, h }); // one tick per line
                lastLine = ln;
                if (searchPanelShowing && from === sel.from && to === sel.to) {
                  ctx.globalAlpha = 0.18;
                  ctx.fillStyle = searchColor;
                  ctx.fillRect(GUTTER_W, y, W - GUTTER_W, h);
                }
              }
            }
          }
        } catch {
          searchTicks = []; // fail-soft — a bad query must never break the minimap
          searchCappedAt = null;
        }
        ctx.globalAlpha = 1;

        // Rendered-object silhouette. The old texture painted each LOGICAL
        // line's word-runs across its ENTIRE wrapped block height — a
        // wrapped paragraph became a solid slab (text-length in logical
        // space, not rendered shape). Now: single-row lines keep the
        // word-run detail (code files, lists — true columns, true indents);
        // wrapped blocks split into their VISUAL rows with the text
        // distributed across them (full rows + partial last row) and a thin
        // inter-row gap, so paragraphs read as striped blocks that end
        // where their text ends. Code fences render as one ruled block.
        // Blank lines stay gaps — that is what keeps paragraph boundaries
        // visible. Faded while search matches show.
        // Faded while the PANEL is showing matches — a query that lingers
        // after the panel closes keeps its ticks but not the fade.
        const dim = searchPanelShowing && searchTicks.length > 0 ? 0.35 : 1;


        // Grouped rendered objects: consecutive fence/table source lines
        // draw as ONE object spanning their combined layout height — which
        // in live mode IS the rendered widget's space (mermaid diagrams,
        // rendered tables), since lineBlockAt heights include widget
        // decorations. Mermaid → outlined diagram box; other fences →
        // ruled code block; tables → grid (row separators + column rules
        // from the header row's pipes).
        let inFence = false;
        let fence: { y0: number; y1: number; mermaid: boolean } | null = null;
        let table: { y0: number; y1: number; tops: number[]; nCols: number; rows: number } | null = null;
        let inFrontmatter = false;
        let inMath = false;
        let math: { y0: number; y1: number } | null = null;

        const flushMath = () => {
          if (!math) return;
          const h = Math.max(MIN_OBJECT_H, math.y1 - math.y0);
          // Math object: faint wash + an ƒ glyph when tall enough.
          ctx.fillStyle = textColor;
          ctx.globalAlpha = 0.06 * dim;
          ctx.fillRect(left, math.y0, drawable, h);
          ctx.globalAlpha = 0.6 * dim;
          if (h >= 5) {
            ctx.font = `italic ${Math.min(8, Math.round(h))}px serif`;
            ctx.textBaseline = 'middle';
            ctx.fillText('ƒ', left + drawable / 2 - 2, math.y0 + h / 2);
          } else {
            ctx.fillRect(left + drawable / 2 - 3, math.y0 + h / 2 - 0.5, 6, 1);
          }
          math = null;
        };

        // Word-run bars for one visual row — shared by prose lines and
        // code-block lines (which differ only in fill color/alpha).
        // One VISUAL row's characters, laid out from column `xCol`. The single
        // primitive for both per-character modes, shared by drawRuns and by the
        // wrapped-paragraph loop further down — which previously drew solid
        // rectangles and so never reached any of this.
        const drawChars = (
          text: string, from: number, to: number,
          xCol: number, y: number, h: number, fallback: string,
        ) => {
          if (y > H || y + h < 0) return; // off-panel: the whole point of scrolling
          // The boost lives HERE rather than in drawRuns, because the wrapped-
          // paragraph loop calls this directly — and that is most of a
          // document's prose. With it upstream, single-row lines got their
          // colour and wrapped body text drew at the raw 0.3 prose alpha,
          // washing every token colour out to grey.
          const priorAlpha = ctx.globalAlpha;
          // fillStyle is restored too: this function assigns a per-character
          // token colour, and leaving the last one behind let a single inline
          // `code` span become the fallback colour for everything drawn after
          // it — the rest of the paragraph taking the mono tint.
          const priorFill = ctx.fillStyle;
          ctx.globalAlpha = Math.min(1, priorAlpha * 2.2);
          const glyphs = useGlyphs && h >= GLYPH_MIN_H;
          const markW = Math.max(0.7, charW - Math.min(0.35, charW * 0.3));
          const cellH = Math.max(1, h);
          let col = xCol;
          for (let c = from; c < to && col < COLS; c++, col++) {
            const code = text.charCodeAt(c);
            if (code === 32 || code === 9) continue;
            const tc = colorAt(lineFrom + c) ?? fallback;
            const x = left + col * charW;
            if (glyphs && code >= GLYPH_FIRST && code <= GLYPH_LAST) {
              const atlas = glyphAtlas(tc, glyphFont);
              ctx.drawImage(
                atlas.canvas,
                (code - GLYPH_FIRST) * atlas.cellW, 0, atlas.cellW, atlas.cellH,
                x, y, charW, cellH,
              );
            } else {
              // Marks cover detail mode, rows too short to carry glyph density,
              // and characters outside the atlas (accents, CJK, symbols) — the
              // last of which hold their column rather than leaving a hole.
              ctx.fillStyle = tc;
              // A horizontal stroke is a rule, not a filled cell. Box
              // characters reach this branch in every mode, so without this
              // every diagram border rendered as a slab.
              if (isHStrokeCode(code)) {
                ctx.fillRect(x, y + Math.max(0, (cellH - 1) / 2), charW, Math.min(cellH, 1));
              } else {
                ctx.fillRect(x, y, markW, cellH);
              }
            }
          }
          ctx.globalAlpha = priorAlpha;
          ctx.fillStyle = priorFill;
        };

        const drawRuns = (text: string, startChar: number, y: number, h: number) => {
          if (y > H || y + h < 0) return; // off-panel
          // 'detail': one mark per character. Worth doing only above 1px per
          // column — the gap keeps neighbours from fusing back into the run
          // bar this mode exists to replace, so word shape and indentation
          // survive instead of being averaged away.
          // Syntax coloring rides on top of the caller's fill: a token color
          // wins where the parser found one, and the caller's own styling
          // (heading accent, quote muting, code tint) stands everywhere else.
          // Restored on the way out so callers keep their invariants.
          const baseFill = ctx.fillStyle;
          const baseAlpha = ctx.globalAlpha;
          let painted: string | null = null;
          const use = (col: string | null) => {
            if (col === painted) return;
            painted = col;
            ctx.fillStyle = col ?? (baseFill as string);
            // Colored tokens carry their hue at a firmer alpha — at the prose
            // fill's 0.3 the palette washes out to grey and the whole point
            // of coloring is lost.
            ctx.globalAlpha = col ? Math.min(1, baseAlpha * 2.2) : baseAlpha;
          };

          // Both per-character modes share one path now. A DOC line can occupy
          // many VISUAL rows once it wraps, so the text is dealt across them:
          // laying a whole line on one row would stretch each character to the
          // full block height, and at ~1.25px wide that is a vertical smear
          // whose neighbours fuse into a bar.
          //
          // Row count is the SMALLER of what the block height holds at natural
          // pitch and what the text needs at COLS columns. Off-screen,
          // CodeMirror only estimates line heights, and a wrapped paragraph's
          // estimate can be a single line — dealing its four rows of text into
          // that height compressed them into an overlapping smear that visibly
          // re-rendered the moment scrolling brought the real measurement in.
          // Truncating is the honest degradation: a clipped silhouette at
          // legible pitch, which expands to the full text when the block is
          // actually measured. (Horizontal overflow needs no guard here —
          // drawChars clips every row at COLS itself.)
          if (perChar) {
            ctx.imageSmoothingEnabled = true;
            const rowH = Math.max(1, rowPx);
            // Text keeps its COLUMN. Drawing the slice from column 0 put it
            // back over the marker the caller had just skipped past, so a dot,
            // dash or checkbox was painted and then buried — visible only in
            // silhouette, whose run path always positioned by true column. It
            // also flattened every indent to zero here, which is why nesting
            // could not be read in these two modes at all.
            //
            // The offset costs columns, so the wrap arithmetic has to spend
            // what is left rather than the full width — the same correction
            // buildLayout makes for a hanging indent, for the same reason.
            const cols = Math.max(1, COLS - startChar);
            const rows = Math.max(1, Math.min(
              MAX_WRAP_ROWS,
              Math.max(1, Math.round(h / rowH)),
              Math.ceil((text.length - startChar) / cols),
            ));
            const step = h / rows;
            const perRow = Math.max(1, Math.ceil((text.length - startChar) / rows));
            const cellH = Math.max(1, step * 0.95);
            for (let r = 0; r < rows; r++) {
              const from = startChar + r * perRow;
              if (from >= text.length) break;
              // Every row starts at the same column, first and continuations
              // alike — which is what a hanging indent looks like.
              drawChars(text, from, Math.min(text.length, from + perRow),
                startChar, y + r * step, cellH, baseFill as string);
            }
            ctx.fillStyle = baseFill;
            ctx.globalAlpha = baseAlpha;
            return;
          }
          // Runs break on whitespace AND on a color change, so a run bar never
          // straddles two token colors.
          let run = -1;
          let runColor: string | null = null;
          const limit = Math.min(text.length, 160);
          const flushRun = (end: number) => {
            if (run === -1) return;
            const x = left + Math.min(run, COLS) * charW;
            const w = Math.max(charW, (Math.min(end, COLS) - Math.min(run, COLS)) * charW);
            use(runColor);
            // A border or rule run draws as a hairline. Length-gated at 3 so
            // ordinary hyphens and equals signs in prose and code never thin
            // out — only a genuine run of line art does.
            if (end - run >= 3 && isLineArtRun(text, run, end)) {
              ctx.fillRect(x, y + Math.max(0, (h - 0.9) / 2), w, Math.min(h, 0.9));
            } else {
              ctx.fillRect(x, y, w, h);
            }
            run = -1;
          };
          for (let c = startChar; c <= limit; c++) {
            const ws = c === limit || text.charCodeAt(c) === 32 || text.charCodeAt(c) === 9;
            if (ws) { flushRun(c); continue; }
            const col = colorAt(lineFrom + c);
            if (run === -1) { run = c; runColor = col; }
            else if (col !== runColor) { flushRun(c); run = c; runColor = col; }
          }
          flushRun(limit);
          use(null);
          ctx.globalAlpha = baseAlpha;
        };

        const flushFence = () => {
          if (!fence) return;
          const h = Math.max(MIN_OBJECT_H, fence.y1 - fence.y0);
          if (fence.mermaid) {
            // Diagram pictogram: three linked boxes, no border (operator
            // aesthetic ruling). Degrades to one centered box when the
            // object is too short for three.
            ctx.fillStyle = textColor;
            ctx.globalAlpha = 0.05 * dim;
            ctx.fillRect(left, fence.y0, drawable, h);
            ctx.globalAlpha = 0.55 * dim;
            const bw = Math.max(6, drawable * 0.2);
            const bh = Math.max(2.5, Math.min(6, h * 0.22));
            if (h < 9) {
              ctx.fillRect(left + (drawable - bw) / 2, fence.y0 + (h - bh) / 2, bw, bh);
            } else {
              const boxes = [
                { x: left + drawable * 0.08, y: fence.y0 + h * 0.12 },
                { x: left + (drawable - bw) / 2, y: fence.y0 + (h - bh) / 2 },
                { x: left + drawable * 0.92 - bw, y: fence.y0 + h * 0.88 - bh },
              ];
              ctx.strokeStyle = textColor;
              ctx.lineWidth = 0.75;
              ctx.beginPath();
              ctx.moveTo(boxes[0].x + bw / 2, boxes[0].y + bh);
              ctx.lineTo(boxes[1].x + bw / 2, boxes[1].y);
              ctx.moveTo(boxes[1].x + bw / 2, boxes[1].y + bh);
              ctx.lineTo(boxes[2].x + bw / 2, boxes[2].y);
              ctx.stroke();
              for (const b of boxes) ctx.fillRect(b.x, b.y, bw, bh);
            }
          } else {
            // Code block: bars were drawn per line in the syntax tint —
            // the flush adds only the 2px left rule that binds them.
            ctx.fillStyle = codeColor;
            ctx.globalAlpha = 0.55 * dim;
            ctx.fillRect(left, fence.y0, 2, h);
          }
          fence = null;
        };

        const flushTable = () => {
          if (!table) return;
          const h = Math.max(MIN_OBJECT_H, table.y1 - table.y0);
          ctx.fillStyle = textColor;
          ctx.strokeStyle = textColor;
          ctx.lineWidth = 1;
          ctx.globalAlpha = 0.07 * dim;
          ctx.fillRect(left, table.y0, drawable, h);
          ctx.globalAlpha = 0.5 * dim;
          ctx.strokeRect(left + 0.5, table.y0 + 0.5, drawable - 1, h - 1);
          ctx.globalAlpha = 0.3 * dim;
          // Row separators: distinct per-line block tops when the layout
          // provides them (edit mode); evenly divided when the whole table
          // collapsed into one rendered widget block (live mode).
          const tops = [...new Set(table.tops.map((t) => Math.round(t)))];
          if (tops.length > 2) {
            // Thinned to the rule gap: at the per-character modes' row pitch a
            // rule per table row is denser than the grid can resolve.
            let lastDrawn = -Infinity;
            for (const t of tops) {
              if (t <= table.y0 + 1 || t >= table.y1 - 1) continue;
              if (t - lastDrawn < MIN_RULE_GAP) continue;
              ctx.fillRect(left, Math.round(t), drawable, 0.75);
              lastDrawn = t;
            }
          } else if (h > 6) {
            const n = Math.min(table.rows, Math.max(2, Math.floor(h / MIN_RULE_GAP)));
            for (let r = 1; r < n; r++) {
              ctx.fillRect(left, Math.round(table.y0 + (h * r) / n), drawable, 0.75);
            }
          }
          // Column rules: evenly distributed across the object's width —
          // header-pipe CHAR positions bunched every short table into the
          // left quarter of the panel (operator-reported). Column COUNT is
          // what carries meaning at this scale, not cell widths.
          // Subsampled when the columns are finer than the rule gap — a wide
          // table drew every one of them into a moire instead of a grid.
          const colGap = drawable / table.nCols;
          const stride = colGap >= MIN_RULE_GAP ? 1 : Math.ceil(MIN_RULE_GAP / colGap);
          for (let ci = stride; ci < table.nCols; ci += stride) {
            ctx.fillRect(Math.round(left + colGap * ci), table.y0, 0.75, h);
          }
          table = null;
        };

        // Bound the sweep to the band. lineBlockAt() is a LAYOUT READ, and
        // running one per line across the whole document on every repaint put
        // real pressure on CodeMirror's measure cycle — enough to stop
        // asynchronously-rendered widgets (mermaid) from settling, since each
        // of their height reports triggers another full sweep. Culling the
        // drawing was not enough; the reads themselves had to go.
        //
        // Fence and frontmatter state cannot simply be skipped, so it is
        // pre-scanned over the lines above the band using iterLines, which
        // touches text only and performs no layout work at all.
        let startLine = 1;
        // Set when the band opens INSIDE a fence: the delimiter that named the
        // language is above the band, so its kind has to be carried in or the
        // fence would be misread as plain code.
        let carriedFenceMermaid = false;
        {
          if (origin > 0) startLine = this.lineAtPanelY(lay, origin);
          if (startLine > 1) {
            let n = 1;
            for (const t of doc.iterLines(1, startLine)) {
              if (/^\s*(```|~~~)/.test(t)) {
                if (!inFence) carriedFenceMermaid = /^\s*(```|~~~)\s*mermaid/i.test(t);
                inFence = !inFence;
              }
              else if (n === 1 && t.trim() === '---') inFrontmatter = true;
              else if (inFrontmatter && t.trim() === '---') inFrontmatter = false;
              n++;
            }
          }
        }

        for (let i = startLine; i <= doc.lines; i++) {
          const line = doc.line(i);
          const text = line.text;
          // Span window for this line. Lines advance monotonically and spans
          // are position-sorted, so the cursor only ever moves forward —
          // retiring spans that ended before this line, then collecting those
          // that overlap it.
          lineFrom = line.from;
          while (spanCursor < spans.length && spans[spanCursor].to <= line.from) spanCursor++;
          lineSpans = [];
          for (let j = spanCursor; j < spans.length && spans[j].from < line.to; j++) {
            if (spans[j].to > line.from) lineSpans.push(spans[j]);
          }
          const isFenceDelim = /^\s*(```|~~~)/.test(text);
          const wasInFence = inFence;
          if (isFenceDelim) inFence = !inFence;
          const fenced = wasInFence || isFenceDelim;
          const yTop = (lay.top[i] ?? 0) - origin;
          const yBot = (lay.top[i + 1] ?? lay.totalH) - origin;
          // Past the band: flush any open object so it still draws, then stop.
          if (yTop > H) {
            flushFence();
            flushTable();
            flushMath();
            break;
          }
          const blockH = Math.max(1, (yBot - yTop) - (perChar ? 0.15 : 0.4));

          if (fenced) {
            flushTable();
            if (!fence) {
              fence = {
                y0: yTop, y1: yBot,
                mermaid: isFenceDelim
                  ? /^\s*(```|~~~)\s*mermaid/i.test(text)
                  : carriedFenceMermaid,
              };
            } else {
              fence.y1 = Math.max(fence.y1, yBot);
            }
            if (!fence.mermaid && text.length > 0) {
              // Code text as bars in the syntax tint (code doesn't wrap).
              ctx.fillStyle = codeColor;
              ctx.globalAlpha = 0.5 * dim;
              drawRuns(text, 0, yTop, blockH);
            }
            continue;
          }
          flushFence();

          // YAML frontmatter (--- fenced block at doc start): key-value
          // bars in the keyword tint behind a dashed left rule — reads as
          // metadata, not prose.
          if (i === 1 && text.trim() === '---') {
            inFrontmatter = true;
            continue;
          }
          if (inFrontmatter) {
            if (text.trim() === '---') {
              inFrontmatter = false;
              continue;
            }
            ctx.fillStyle = style.getPropertyValue('--color-syntax-keyword').trim() || accent;
            ctx.globalAlpha = 0.4 * dim;
            if (text.length > 0) drawRuns(text, 0, yTop, blockH);
            for (let dy = 0; dy < blockH; dy += 4) {
              ctx.fillRect(left, yTop + dy, 1.5, Math.min(2, blockH - dy));
            }
            continue;
          }

          // Math blocks ($$ … $$): grouped object like mermaid. A
          // single-line $$…$$ is its own object.
          if (/^\s*\$\$/.test(text)) {
            flushTable();
            if (!inMath) {
              math = { y0: yTop, y1: yBot };
              if (!/^\s*\$\$.*\$\$\s*$/.test(text) || text.trim() === '$$') inMath = true;
              if (!inMath) flushMath(); // single-line object
            } else {
              inMath = false;
              math!.y1 = Math.max(math!.y1, yBot);
              flushMath();
            }
            continue;
          }
          if (inMath && math) {
            math.y1 = Math.max(math.y1, yBot);
            continue;
          }

          if (/^\s*\|/.test(text)) {
            {
              if (!table) {
                // Column count from the header row: split on pipes, drop the
                // empty edge cells a leading/trailing pipe produces.
                const cells = text.split('|');
                if (cells.length && cells[0].trim() === '') cells.shift();
                if (cells.length && cells[cells.length - 1].trim() === '') cells.pop();
                table = { y0: yTop, y1: yBot, tops: [], nCols: Math.max(1, cells.length), rows: 0 };
              }
              table.y1 = Math.max(table.y1, yBot);
              table.tops.push(yTop);
              table.rows++;
              continue;
            }
            // Otherwise this is raw source (edit mode) — fall through and draw
            // the row's characters like any other line.
          }
          flushTable();

          if (text.length === 0) continue; // blank = paragraph gap

          // Image: faint wash over the image's RENDERED space (live-mode
          // widget height) + a compact centered image icon — same object
          // language as the math ƒ (extent = wash, identity = glyph), not
          // a frame that reads as a solid block. CONTAINS-match, not
          // starts-with: images commonly sit mid-line after a label, and
          // the inline widget still owns the block's height.
          if (/!\[[^\]]*\]\(/.test(text)) {
            const h = Math.max(MIN_OBJECT_H, yBot - yTop);
            ctx.fillStyle = textColor;
            ctx.globalAlpha = 0.06 * dim;
            ctx.fillRect(left, yTop, drawable, h);
            ctx.globalAlpha = 0.6 * dim;
            const iw = 9;
            const ih = 7;
            if (h >= ih + 1) {
              const ix = left + (drawable - iw) / 2;
              const iy = yTop + (h - ih) / 2;
              ctx.strokeStyle = textColor;
              ctx.lineWidth = 0.75;
              ctx.strokeRect(ix + 0.4, iy + 0.4, iw - 0.8, ih - 0.8);
              ctx.beginPath();
              ctx.arc(ix + iw * 0.3, iy + ih * 0.35, 0.8, 0, Math.PI * 2);
              ctx.fill();
              ctx.beginPath();
              ctx.moveTo(ix + 1, iy + ih - 1);
              ctx.lineTo(ix + iw * 0.45, iy + ih * 0.45);
              ctx.lineTo(ix + iw * 0.65, iy + ih * 0.7);
              ctx.lineTo(ix + iw * 0.8, iy + ih * 0.55);
              ctx.lineTo(ix + iw - 1, iy + ih - 1);
              ctx.stroke();
            } else {
              ctx.fillRect(left + drawable / 2 - 3, yTop + h / 2 - 1, 6, 2);
            }
            continue;
          }

          // Horizontal rule: a real line, not a bar of dash-runs.
          if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(text)) {
            ctx.fillStyle = textColor;
            ctx.globalAlpha = 0.5 * dim;
            ctx.fillRect(left, yTop + blockH / 2, drawable, 0.75);
            continue;
          }

          const lineFacts = classifySourceLine(text);
          const isHeading = lineFacts.kind === 'heading';
          ctx.fillStyle = isHeading ? accent : textColor;
          ctx.globalAlpha = (isHeading ? 0.85 : 0.3) * dim;
          // Where a marker glyph sits: the line's own indent, capped so a
          // deeply indented line cannot push its glyph off the panel.
          const glyphX = left + Math.min(lineFacts.indent, 40) * charW;

          // Blockquote: the classic quote rule at the marker position;
          // quoted text renders slightly more muted, past the marker.
          if (lineFacts.kind === 'quote') {
            ctx.fillStyle = accent;
            ctx.globalAlpha = 0.55 * dim;
            ctx.fillRect(glyphX, yTop, 1.5, blockH);
            ctx.fillStyle = textColor;
            ctx.globalAlpha = 0.25 * dim;
            drawRuns(text, lineFacts.contentFrom, yTop, Math.max(1, blockH - 0.4));
            continue;
          }

          // List-item glyphs (operator ruling): todos draw their checkbox
          // (filled = checked), ordered items draw their actual number when
          // the row is tall enough to carry a digit. Text bars then start
          // AFTER the marker so the glyph isn't buried under its own bar.
          // One marker vocabulary for every list kind — SHAPE carries the kind,
          // and the glyph ALWAYS draws. Two things follow, and both were bugs.
          //
          // The marker columns now belong to the glyph in every branch, so
          // scanFrom skips them uniformly. Before, an ordered item skipped them
          // unconditionally while its digit was gated on `blockH >= 4` — and
          // MODE_ROW_PX tops out at 3px, so a single-line item could never
          // clear that gate in any mode and left a blank notch exactly where
          // its number was supposed to be. A plain bullet had the opposite
          // problem: no glyph at all, its `- ` drawn as ordinary prose bars, so
          // a bulleted list was indistinguishable from paragraphs.
          //
          // And no literal text. This file's own premise is that a glyph at
          // ~1.25px per column is not a readable letter and INK DENSITY is what
          // reads — a 4px digit was arguing with that, and only ever appeared
          // on the subset of items long enough to wrap. Shape-encodes-kind is
          // the rule the pin glyphs already follow (ui.md), for the same reason
          // a 4px search tick could not be carried by hue alone.
          // Markers wear --color-accent, resolved at draw time like every other
          // colour here, so they follow a theme switch with the rest of the
          // panel. That is also the colour a list marker already has in the
          // other two surfaces — ::marker in prose.css and .cm-lp-bullet /
          // .cm-lp-olmark in the live view — so one document reads the same way
          // whichever of the three you are looking at. fillStyle is restored
          // before the text runs; leaving it set would paint the prose accent.
          let scanFrom = 0;
          if (lineFacts.kind === 'task') {
            const s = Math.max(2.5, Math.min(4.5, blockH));
            const gy = yTop + Math.max(0, (blockH - s) / 2);
            ctx.fillStyle = accent;
            ctx.globalAlpha = dim;
            if (lineFacts.checked) {
              ctx.fillRect(glyphX, gy, s, s);
            } else {
              ctx.strokeStyle = accent;
              ctx.lineWidth = 0.75;
              ctx.strokeRect(glyphX + 0.4, gy + 0.4, s - 0.8, s - 0.8);
            }
            ctx.fillStyle = textColor;
            ctx.globalAlpha = 0.3 * dim;
            scanFrom = lineFacts.contentFrom;
          } else if (lineFacts.kind === 'ordered' || lineFacts.kind === 'bullet') {
            // Full row height and fully opaque. A sub-row mark at 0.75 alpha
            // was PRESENT but unusable as a positional reference on a high-DPI
            // display — findable when zoomed, gone at normal viewing distance,
            // which is the only distance that matters for a panel you glance
            // at. Operator compared four sizes rendered at true geometry and
            // took the largest.
            //
            // Height is now fixed, so WIDTH carries the kind: an ordered item
            // is twice a bullet's. Text still starts at its own true column, so
            // in the narrowest mode a wide marker is partly overdrawn by the
            // first word — that is what was compared, and it stays legible.
            const w = lineFacts.kind === 'ordered' ? 4 : 2;
            ctx.fillStyle = accent;
            ctx.globalAlpha = dim;
            ctx.fillRect(glyphX, yTop, w, blockH);
            ctx.fillStyle = textColor;
            ctx.globalAlpha = 0.3 * dim;
            scanFrom = lineFacts.contentFrom;
          }

          // Visual-row estimate from layout height, clamped by what the
          // text could actually fill — live-mode widget decorations
          // (mermaid, images) inflate block.height far past text height,
          // and the clamp degrades those blocks to a short silhouette
          // instead of a tall false one.
          const rows = Math.min(
            Math.max(1, Math.round(blockH / Math.max(rowPx, 1))),
            Math.ceil(text.length / 110) + 1,
          );

          if (rows === 1) {
            // Single visual row: word-run detail at true columns (the old
            // renderer's strength — code lines, list indents). Bars start
            // after any list marker whose glyph was drawn above.
            const y = isHeading && blockH > 2 ? yTop + 1 : yTop;
            const h = Math.max(1, blockH - (isHeading && blockH > 2 ? 1 : 0));
            drawRuns(text, scanFrom, y, h);
            continue;
          }

          // Wrapped block: distribute the text across visual rows. First
          // row starts at the line's indent (or after a drawn list-marker
          // glyph); middle rows run full width; the last row's width is
          // the remainder — the paragraph's true rendered shape.
          let indent = 0;
          while (indent < text.length && (text[indent] === ' ' || text[indent] === '\t')) indent++;
          const indentCols = Math.min(Math.max(indent, scanFrom), 40);
          const rowH = blockH / rows;
          const gap = rowH > 1.6 ? 0.5 : 0; // tiny scales degrade gracefully
          const firstRowCols = 110 - indentCols;
          // Captured before the loop: read inside it, this would pick up
          // whatever colour the previous row's last character happened to set.
          const rowFallback = ctx.fillStyle as string;
          for (let r = 0; r < rows; r++) {
            const y = yTop + r * rowH;
            const h = Math.max(0.8, rowH - gap);
            let xCols = 0;
            let wCols = 110;
            if (r === 0) {
              xCols = indentCols;
              wCols = firstRowCols;
            } else if (r === rows - 1) {
              const remaining = (text.length - indent) - firstRowCols - (rows - 2) * 110;
              wCols = Math.max(6, Math.min(110, remaining));
            }
            if (perChar) {
              // Same row geometry, real characters instead of a solid bar.
              // The column layout above already models the paragraph's true
              // rendered shape, so the characters simply fill it.
              const start = Math.max(indent, scanFrom);
              const from = r === 0 ? start : start + firstRowCols + (r - 1) * 110;
              drawChars(text, from, Math.min(text.length, from + wCols), xCols, y, h,
                rowFallback);
              continue;
            }
            ctx.fillRect(left + xCols * charW, y, wCols * charW, h);
          }
        }
        flushFence(); // objects running to EOF
        flushTable();
        flushMath();
        ctx.globalAlpha = 1;

        // Search tick lane — opaque, on top of everything.
        ctx.fillStyle = searchColor;
        for (const t of searchTicks) ctx.fillRect(W - SEARCH_LANE_W, t.y, SEARCH_LANE_W, t.h);
        // Past the cap: a dotted lane to the end of the document — "matches
        // continue, not drawn" — so the cap admits itself the way the scan's
        // and the status bar's do. Clamped to this band; it can be long.
        if (searchCappedAt !== null) {
          const y1 = Math.min(H, lay.totalH - origin);
          ctx.globalAlpha = 0.5;
          for (let y = Math.max(0, searchCappedAt); y < y1; y += 4) {
            ctx.fillRect(W - SEARCH_LANE_W, y, SEARCH_LANE_W, 2);
          }
          ctx.globalAlpha = 1;
        }
      }

      panelY(e: MouseEvent): number {
        return e.clientY - this.panel.getBoundingClientRect().top;
      }

      scrollToPanelY(y: number, grabOffset: number) {
        // Panel y -> line via our layout, line -> editor scroll via CodeMirror.
        // The reconciliation happens HERE, at line granularity, which is what
        // lets the two layout models disagree about heights without a click
        // ever landing on the wrong line.
        const lay = this.layout();
        const { scrollDOM } = this.view;
        const doc = this.view.state.doc;
        const targetY = Math.max(0, Math.min(y - grabOffset + this.viewWindow().origin, lay.totalH - 1));
        const line = this.lineAtPanelY(lay, targetY);
        try {
          const block = this.view.lineBlockAt(doc.line(line).from);
          scrollDOM.scrollTop = Math.max(
            0,
            Math.min(block.top, scrollDOM.scrollHeight - scrollDOM.clientHeight),
          );
        } catch { /* fail-soft — never break scrolling */ }
      }

      onMouseDown = (e: MouseEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const y = this.panelY(e);
        const { overlayTop, overlayH } = this.viewWindow();
        const onOverlay = y >= overlayTop && y <= overlayTop + overlayH;
        // Grab the overlay where clicked; a click outside jumps first
        // (centering the viewport there), then drags from center.
        const grabOffset = onOverlay ? y - overlayTop : overlayH / 2;
        this.drag = { grabOffset };
        if (!onOverlay) this.scrollToPanelY(y, grabOffset);
      };

      onMouseMove = (e: MouseEvent) => {
        if (!this.drag) return;
        e.preventDefault();
        this.scrollToPanelY(this.panelY(e), this.drag.grabOffset);
      };

      onMouseUp = () => {
        this.drag = null;
      };

      destroy() {
        cancelAnimationFrame(this.rafBars);
        cancelAnimationFrame(this.rafOverlay);
        window.clearTimeout(this.typingTimer);
        // The parse continuation is scheduled against the window, so without
        // this it would fire into a torn-down view after a mode switch.
        window.clearTimeout(this.idleTimer);
        (window as unknown as { cancelIdleCallback?: (h: number) => void })
          .cancelIdleCallback?.(this.idleTimer);
        this.themeObserver.disconnect();
        this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
        this.panel.removeEventListener('mousedown', this.onMouseDown);
        this.panel.removeEventListener('wheel', this.onWheel);
        window.removeEventListener('mousemove', this.onMouseMove);
        window.removeEventListener('mouseup', this.onMouseUp);
        this.panel.remove();
      }
    },
  );

  return [plugin, reserveWidth];
}
