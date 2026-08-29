import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { getSearchQuery, searchPanelOpen } from '@codemirror/search';
import { syntaxTree, forceParsing } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';
import { diffLinesField } from './diffField';

/**
 * Layout-true minimap. Replaces @replit/codemirror-minimap, whose canvas is
 * drawn in DOC-LINE space while its overlay tracks SCROLL-PIXEL space — two
 * coordinate systems that disagree whenever lines wrap, ranges are hidden,
 * or widgets add height (measured: permanently offset on real files).
 *
 * Single coordinate system: CodeMirror's own layout. Every y-position comes
 * from `view.lineBlockAt(...).top` and the scale from CodeMirror's own layout
 * — the same numbers the editor scrolls by — so canvas rows, the viewport
 * overlay, and click/drag targets CANNOT drift from the text.
 *
 * FIXED DENSITY, SCROLLING PANEL. The scale comes from the mode's target
 * pixels-per-line (MODE_ROW_PX), not from the document's length, and the panel
 * shows a window onto the document rather than all of it. Always-fit was the
 * earlier rule and it capped fidelity absolutely: a long file compressed until
 * a line was a fraction of a pixel, which no amount of per-character drawing
 * survives. A document that already fits still expands to fill the panel.
 *
 * `originY()` is the panel's scroll offset, DERIVED from the editor's scroll
 * position rather than held independently — the two cannot disagree. Every
 * doc-to-panel conversion subtracts it, and the inverse (click, drag) adds it
 * back, so there is still exactly one coordinate system.
 *
 * Draw paths are split for cost: the bar canvas repaints on doc/geometry
 * changes (debounced while typing), on scroll (the visible window moved), and
 * on theme switches (data-theme observer — colors resolve at draw). Scroll
 * repaints stay cheap because off-panel rows are culled before any canvas work
 * and token spans are cached against the syntax tree that produced them.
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
const MAX_SEARCH_MATCHES = 2000; // ticks saturate visually long before this

export interface MinimapSpec {
  /** 1-based doc lines to mark changed (diff view). */
  changed?: ReadonlySet<number>;
  /** CSS custom property for the changed-line color, resolved at draw time
   *  (canvas can't use var() strings) so theme switches repaint correctly. */
  colorVar?: string;
  /** Fidelity mode. Fixes the panel width and the text-drawing strategy for
   *  the life of this extension — callers construct one per mode. */
  mode?: Exclude<MinimapMode, 'off'>;
}

export function layoutMinimap(spec: MinimapSpec = {}): Extension {
  const changed = spec.changed ?? new Set<number>();
  const colorVar = spec.colorVar ?? '--color-accent';
  const mode = spec.mode ?? 'silhouette';
  const panelWidth = MODE_WIDTH[mode];
  // At >=1px per column a character is its own visible mark; below that the
  // rasterizer merges neighbours regardless, so runs are the honest primitive.
  const useGlyphs = mode === 'glyph';
  const perChar = mode === 'detail' || useGlyphs;
  // Structural pictograms — table grids, mermaid boxes, image washes, math
  // glyphs — stand IN PLACE OF a block's text. That is the right trade at
  // silhouette scale, where the characters would be illegible mush and the
  // shape is the only thing that can survive. In glyph mode it inverts: the
  // pictogram is now the LOWER-fidelity choice, and a table drawn as an empty
  // outlined grid is a hole in a panel whose whole job is to look like the
  // page. So glyph mode renders those blocks as text, the way VS Code does.
  const pictograms = !useGlyphs;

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
          if (was !== is) return true; // ticks appear/vanish with the panel
          if (!is) return false;
          if (u.selectionSet) return true; // active-match band follows findNext
          return !getSearchQuery(u.startState).eq(getSearchQuery(u.state));
        } catch {
          return false; // fail-soft — never white-screen the editor
        }
      }

      /** Content CSS px -> panel CSS px. Always-fit: whole doc on the panel. */
      /** Panel pixels per editor pixel. Fixed by the mode's target density,
       *  except when the whole document already fits — a short file still
       *  expands to fill the panel rather than huddling at the top. */
      k(): number {
        const H = this.panel.clientHeight;
        const content = Math.max(this.view.contentHeight, 1);
        const dense = Math.min(MODE_ROW_PX[mode] / Math.max(this.view.defaultLineHeight, 1), MAX_SCALE);
        if (content * dense <= H) return Math.min(H / content, MAX_SCALE);
        return dense;
      }

      /** The panel's own scroll offset, in panel pixels. Derived from the
       *  editor's scroll position rather than held independently, so the two
       *  can never disagree: at the top of the file the panel shows the top,
       *  at the bottom it shows the bottom, and the viewport box travels
       *  within the panel in between. Zero whenever the document fits. */
      originY(): number {
        const H = this.panel.clientHeight;
        const total = this.view.contentHeight * this.k();
        if (total <= H) return 0;
        const { scrollTop, scrollHeight, clientHeight } = this.view.scrollDOM;
        const max = scrollHeight - clientHeight;
        const frac = max > 0 ? Math.min(1, Math.max(0, scrollTop / max)) : 0;
        return frac * (total - H);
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
        const k = this.k();
        const { scrollTop, clientHeight } = this.view.scrollDOM;
        this.overlay.style.top = `${scrollTop * k - this.originY()}px`;
        this.overlay.style.height = `${Math.max(8, clientHeight * k)}px`;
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

        const k = this.k();
        const origin = this.originY();
        const totalH = this.view.contentHeight * k;
        const bandH = Math.max(H, Math.min(totalH, H * BAND_PANELS));
        // Band is capped by the browser's canvas height limit as well as by
        // BAND_PANELS — a tall document must never allocate an invalid canvas.
        const cap = Math.min(bandH, MAX_BAND_PX);
        const wantTop = Math.max(0, Math.min(origin - (cap - H) / 2, totalH - cap));
        const sig = `${W}|${cap}|${dpr}|${k}|${this.bandEpoch}`;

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
        const k = this.k();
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
        let spans: TokenSpan[] = [];
        if (doc.lines <= SYNTAX_MAX_LINES) {
          try {
            const tree = syntaxTree(view.state);
            if (tree.length < doc.length) forceParsing(view, doc.length, PARSE_BUDGET_MS);
            const parsed = syntaxTree(view.state);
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
            // One frame-sized budget will not reach the end of a long
            // document, and once the view goes idle nothing else triggers a
            // repaint — so color would stop partway down and stay there. The
            // continuation runs on IDLE rather than on the typing debounce, so
            // the panel fills in progressively without ever competing with the
            // editor for a frame. The strict comparison stops it when the
            // parser can make no further progress.
            if (parsed.length < doc.length && parsed.length > this.parsedTo) {
              this.parsedTo = parsed.length;
              window.clearTimeout(this.idleTimer);
              this.idleTimer = whenIdle(() => {
                this.invalidateBand(); // newly parsed region carries new colour
                this.scheduleBars(false);
              });
            }
          } catch {
            // Fail-soft: an unparsed doc simply draws uncolored.
          }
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
          const block = view.lineBlockAt(doc.line(ln).from);
          const y = block.top * k - origin;
          const h = Math.max(2, block.height * k);
          ctx.globalAlpha = 0.16;
          ctx.fillStyle = changeColor;
          ctx.fillRect(GUTTER_W, y, W - GUTTER_W, h);
          ctx.globalAlpha = 1;
          ctx.fillRect(0, y, GUTTER_W, h);
        }

        // Search matches — panel-open gated (same reason as searchStateChanged:
        // the defaultQuery selection fallback must never paint). The active
        // match gets a full-width wash UNDER the text, same layering as the
        // diff bands; every match collects a tick for the right-edge lane,
        // drawn AFTER the text so dense texture can't bury it. The lane's
        // 4px is free by construction: word runs end at W-4, diff owns the
        // left strip.
        let searchTicks: { y: number; h: number }[] = [];
        try {
          if (searchPanelOpen(view.state)) {
            const query = getSearchQuery(view.state);
            if (query.search && query.valid) {
              const sel = view.state.selection.main;
              const cursor = query.getCursor(view.state) as Iterator<{ from: number; to: number }>;
              let guard = 0; // absolute cycle cap — pathological regexps
              for (let step = cursor.next(); !step.done; step = cursor.next()) {
                if (searchTicks.length >= MAX_SEARCH_MATCHES || ++guard > 10000) break;
                const { from, to } = step.value;
                if (from === to) continue; // zero-length regexp match (a*) — no tick
                const block = view.lineBlockAt(from);
                const y = block.top * k - origin;
                const h = Math.max(2, block.height * k);
                searchTicks.push({ y, h });
                if (from === sel.from && to === sel.to) {
                  ctx.globalAlpha = 0.18;
                  ctx.fillStyle = searchColor;
                  ctx.fillRect(GUTTER_W, y, W - GUTTER_W, h);
                }
              }
            }
          }
        } catch {
          searchTicks = []; // fail-soft — a bad query must never break the minimap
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
        const dim = searchTicks.length > 0 ? 0.35 : 1;
        const lineH = Math.max(view.defaultLineHeight, 1);

        // Grouped rendered objects: consecutive fence/table source lines
        // draw as ONE object spanning their combined layout height — which
        // in live mode IS the rendered widget's space (mermaid diagrams,
        // rendered tables), since lineBlockAt heights include widget
        // decorations. Mermaid → outlined diagram box; other fences →
        // ruled code block; tables → grid (row separators + column rules
        // from the header row's pipes).
        let inFence = false;
        let fence: { y0: number; y1: number; mermaid: boolean; pict: boolean } | null = null;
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
              ctx.fillRect(x, y, markW, cellH);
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
          // Row count takes the LARGER of what the block height suggests and
          // what the text needs at COLS columns. Height alone is not
          // trustworthy — CodeMirror measures line heights only inside the
          // rendered viewport, so an off-screen wrapped paragraph reports a
          // one-row estimate, and dealing its 300 characters onto one row runs
          // them past the panel edge. Length bounds the extent regardless.
          if (perChar) {
            ctx.imageSmoothingEnabled = true;
            const rowH = Math.max(1, lineH * k);
            const rows = Math.max(1, Math.min(MAX_WRAP_ROWS, Math.max(
              Math.round(h / rowH),
              Math.ceil((text.length - startChar) / COLS),
            )));
            const step = h / rows;
            const perRow = Math.max(1, Math.ceil((text.length - startChar) / rows));
            const cellH = Math.max(1, step * 0.95);
            for (let r = 0; r < rows; r++) {
              const from = startChar + r * perRow;
              if (from >= text.length) break;
              drawChars(text, from, Math.min(text.length, from + perRow),
                0, y + r * step, cellH, baseFill as string);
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
            ctx.fillRect(x, y, w, h);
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
          if (fence.mermaid && fence.pict) {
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
          const topDocY = Math.max(0, origin / k);
          if (topDocY > 0) {
            const b = view.lineBlockAtHeight(topDocY);
            startLine = doc.lineAt(b.from).number;
          }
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
          const block = view.lineBlockAt(line.from);
          const yTop = block.top * k - origin;
          const yBot = (block.top + block.height) * k - origin;
          // Past the band: flush any open object so it still draws, then stop.
          if (yTop > H) {
            flushFence();
            flushTable();
            flushMath();
            break;
          }
          const blockH = Math.max(1, block.height * k - (perChar ? 0.15 : 0.4));
          // A block far taller than its text needs is a RENDERED WIDGET — a
          // live-mode table, mermaid diagram or math block. Its source lines
          // are hidden, so drawing characters would paint text the reader
          // cannot see, into space the widget actually occupies; the pictogram
          // is the honest representation there. Raw source (edit mode) has a
          // block height of about one line, and there the text IS what is on
          // screen, so glyph mode draws it.
          const widgetBlock = block.height > lineH * 1.6 && text.length <= COLS;
          const usePictogram = pictograms || widgetBlock;

          if (fenced) {
            flushTable();
            if (!fence) {
              fence = {
                y0: yTop, y1: yBot,
                mermaid: isFenceDelim
                  ? /^\s*(```|~~~)\s*mermaid/i.test(text)
                  : carriedFenceMermaid,
                // A mermaid fence ALWAYS takes its pictogram, in every mode.
                // Its source is a diagram DSL, not prose: the characters carry
                // no useful shape at this scale and the diagram glyph is
                // strictly more informative, so there is nothing to gain by
                // drawing the text — the same call already made for images.
                // Tables keep the widget heuristic, because a table's source
                // IS tabular text and worth drawing when it is on screen.
                pict: true,
              };
            } else {
              fence.y1 = Math.max(fence.y1, yBot);
            }
            if ((!fence.mermaid || !fence.pict) && text.length > 0) {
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
          if (/^\s*\$\$/.test(text) && usePictogram) {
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
            // Decided ONCE, at the first row, then held for the whole table.
            // Per-row deciding is what rendered tables half-and-half: in live
            // preview only the FIRST row carries the rendered widget's height,
            // so it opened a grid while every following row failed the test,
            // flushed that one-row grid and drew itself as characters.
            if (table || usePictogram) {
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

          const isHeading = /^#{1,6}\s/.test(text);
          ctx.fillStyle = isHeading ? accent : textColor;
          ctx.globalAlpha = (isHeading ? 0.85 : 0.3) * dim;

          // Blockquote: the classic quote rule at the marker position;
          // quoted text renders slightly more muted, past the marker.
          const quoteM = /^(\s*)((?:>\s*)+)/.exec(text);
          if (quoteM) {
            ctx.globalAlpha = 0.55 * dim;
            ctx.fillRect(left + Math.min(quoteM[1].length, 40) * charW, yTop, 1.5, blockH);
            ctx.globalAlpha = 0.25 * dim;
            drawRuns(text, quoteM[0].length, yTop, Math.max(1, blockH - 0.4));
            continue;
          }

          // List-item glyphs (operator ruling): todos draw their checkbox
          // (filled = checked), ordered items draw their actual number when
          // the row is tall enough to carry a digit. Text bars then start
          // AFTER the marker so the glyph isn't buried under its own bar.
          let scanFrom = 0;
          const todoM = /^(\s*)[-*+]\s+\[([ xX])\]\s?/.exec(text);
          const numM = todoM ? null : /^(\s*)(\d{1,3})[.)]\s+/.exec(text);
          if (todoM) {
            const s = Math.max(2.5, Math.min(4.5, blockH));
            const gx = left + Math.min(todoM[1].length, 40) * charW;
            const gy = yTop + Math.max(0, (blockH - s) / 2);
            ctx.globalAlpha = 0.75 * dim;
            if (todoM[2] !== ' ') {
              ctx.fillRect(gx, gy, s, s);
            } else {
              ctx.strokeStyle = ctx.fillStyle as string;
              ctx.lineWidth = 0.75;
              ctx.strokeRect(gx + 0.4, gy + 0.4, s - 0.8, s - 0.8);
            }
            ctx.globalAlpha = 0.3 * dim;
            scanFrom = todoM[0].length;
          } else if (numM) {
            if (blockH >= 4) {
              ctx.globalAlpha = 0.8 * dim;
              ctx.font = `${Math.min(7, Math.max(4, Math.round(blockH)))}px monospace`;
              ctx.textBaseline = 'top';
              ctx.fillText(numM[2], left + Math.min(numM[1].length, 40) * charW, yTop);
              ctx.globalAlpha = 0.3 * dim;
            }
            scanFrom = numM[0].length;
          }

          // Visual-row estimate from layout height, clamped by what the
          // text could actually fill — live-mode widget decorations
          // (mermaid, images) inflate block.height far past text height,
          // and the clamp degrades those blocks to a short silhouette
          // instead of a tall false one.
          const rows = Math.min(
            Math.max(1, Math.round(block.height / lineH)),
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
      }

      panelY(e: MouseEvent): number {
        return e.clientY - this.panel.getBoundingClientRect().top;
      }

      scrollToPanelY(y: number, grabOffset: number) {
        const k = this.k();
        const { scrollDOM } = this.view;
        const target = (y - grabOffset + this.originY()) / k;
        scrollDOM.scrollTop = Math.max(
          0,
          Math.min(target, scrollDOM.scrollHeight - scrollDOM.clientHeight),
        );
      }

      onMouseDown = (e: MouseEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const y = this.panelY(e);
        const k = this.k();
        const overlayTop = this.view.scrollDOM.scrollTop * k - this.originY();
        const overlayH = Math.max(8, this.view.scrollDOM.clientHeight * k);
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
