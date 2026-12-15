// THE mermaid render path — one cache, one queue, one dynamic import, shared by
// every surface that draws a diagram (the live-preview widget in
// MarkdownEditor, the Preview renderer in MermaidBlock, and the expand overlay).
//
// This module carries NO static `import mermaid` on purpose. mermaid is ~550KB;
// pulling it into any statically-reachable module drags it into that chunk. The
// import lives inside renderMermaidSvg, so importing this file costs nothing
// until a diagram actually renders — which is what lets the editor path,
// the lazily-loaded preview, and an overlay mounted from App all share it.
// (Before this module existed, MarkdownEditor inline-copied the theme pick
// specifically to avoid reaching into the statically-importing MermaidBlock.)

import type { MermaidConfig } from 'mermaid';

export type MermaidBucket = 'default' | 'dark';

// Diagrams are laid out at the document's text size. mermaid's own default is
// 16px in boxes padded to match, so a small flowchart drew larger than the
// prose around it.
//
// The spacing has to shrink with the text: font size alone took a flowchart
// from 590px tall to 542, because most of a diagram is fixed padding and gaps.
// These are mermaid's defaults times 13/16, for the types whose layout is
// spaced from config. Pie, gantt, journey, timeline, quadrant, xychart and most
// of the rarer types draw to fixed sizes and are left as they are. index.css
// lists the types that do shrink, to undo it in the expanded view.
//
// One fixed size, not the live editor zoom: it is baked into the SVG, so
// tracking the zoom would re-render every diagram, and re-key every cached
// height the minimap is drawn from, on each zoom step. Preview's zoom scales
// the finished diagram along with everything else. A constant, so it needs no
// place in the cache key.
const DOC_TEXT_PX = 13;
const MERMAID_TEXT_PX = 16;
const fit = (px: number) => Math.round((px * DOC_TEXT_PX) / MERMAID_TEXT_PX);

/** Built per call: mermaid keeps and merges into what it is handed. A diagram's
 *  own front matter or init directive still overrides any of it. */
function documentScale(): MermaidConfig {
  const spacing = { nodeSpacing: fit(50), rankSpacing: fit(50) };
  return {
    // Two settings for one size: sequence diagrams read only the first, the
    // rest only the second.
    fontSize: DOC_TEXT_PX,
    themeVariables: { fontSize: `${DOC_TEXT_PX}px` },
    // wrappingWidth too, so labels break where they did before.
    flowchart: { ...spacing, padding: fit(15), wrappingWidth: fit(200) },
    class: spacing,
    state: spacing,
    er: {
      nodeSpacing: fit(140), rankSpacing: fit(80), entityPadding: fit(15),
      minEntityWidth: fit(100), minEntityHeight: fit(75),
    },
    sequence: {
      width: fit(150), height: fit(65), actorMargin: fit(50), messageMargin: fit(35),
      boxMargin: fit(10), noteMargin: fit(10), diagramMarginX: fit(50),
    },
  };
}

/** Theme names with a light background. Update when adding a light theme to
 *  src/themes/. */
const LIGHT_THEMES = ['forge-light', 'paper'];

/** Collapse the 12 app themes onto mermaid's binary light/dark axis. */
export function pickMermaidTheme(theme: string): MermaidBucket {
  return LIGHT_THEMES.includes(theme) ? 'default' : 'dark';
}

/** Cache/identity key. Callers that key their OWN per-diagram state (zoom, for
 *  instance) should use this so their entries line up with the SVG's. */
export function mermaidCacheKey(bucket: MermaidBucket, code: string): string {
  // Trimmed, so two callers that derive the SAME diagram by different routes
  // still land on one entry. The widget slices its source from the parse tree's
  // CodeText node; the background prewarm rebuilds it from raw lines, because
  // it must reach diagrams past the parser's lazy frontier. Those agree on the
  // content and can disagree on surrounding whitespace, which no diagram
  // depends on — and an un-normalized key would have split them into two cache
  // entries, quietly making the prewarm useless for the exact case it exists
  // to serve.
  return `${bucket}|${code.trim()}`;
}

// Rendered-SVG cache keyed on the COLLAPSED bucket, not the raw theme name, so
// re-renders don't re-run the expensive mermaid.render AND switching between two
// same-mode themes (two darks, say) reuses the cache instead of producing an
// identical SVG. Unbounded per session — acceptable, consistent with
// imageDataUrlCache. Theme is baked into the SVG, so crossing the light/dark
// boundary re-themes on the next rebuild: a tiny self-healing window.
const svgCache = new Map<string, string>();

/** Synchronous cache peek — lets a caller paint immediately instead of flashing
 *  a placeholder for a diagram that is already rendered. */
export function getCachedMermaidSvg(bucket: MermaidBucket, code: string): string | undefined {
  return svgCache.get(mermaidCacheKey(bucket, code));
}

// Serialize renders. mermaid has ONE global renderer (a singleton mermaidAPI plus
// a shared temporary DOM node), so several `mermaid.render` calls in flight at
// once — several diagrams on first paint — clobber each other and the diagrams
// flicker, redraw, or swap. Cache-MISS renders run one at a time through this
// chain; cache hits never queue.
let chain: Promise<unknown> = Promise.resolve();
const RENDER_TIMEOUT_MS = 8000;

let counter = 0;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('mermaid render timed out')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function renderMermaidSvg(bucket: MermaidBucket, code: string): Promise<string> {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({ ...documentScale(), startOnLoad: false, theme: bucket, securityLevel: 'strict' });
  const { svg } = await mermaid.render(`mermaid-${++counter}`, code);
  return svg;
}

/** Render `code`, queued behind any in-flight render. Resolves with the SVG and
 *  REJECTS on failure so the caller can surface its own error panel — the chain
 *  itself always survives, so one bad diagram can never deadlock the rest. */
export function queueMermaidRender(bucket: MermaidBucket, code: string): Promise<string> {
  const key = mermaidCacheKey(bucket, code);
  const cached = svgCache.get(key);
  if (cached) return Promise.resolve(cached);

  const run = chain.then(async () => {
    // Another caller may have rendered this exact diagram while we waited.
    const ready = svgCache.get(key);
    if (ready) return ready;
    const svg = await withTimeout(renderMermaidSvg(bucket, code), RENDER_TIMEOUT_MS);
    svgCache.set(key, svg);
    return svg;
  });

  // The chain swallows outcomes so a failed render neither breaks the queue nor
  // escapes as an unhandled rejection; `run` keeps the rejection for the caller.
  chain = run.catch(() => {});
  return run;
}

// ── Height knowledge ──
// A widget's height is unknown to CodeMirror until the widget is in the DOM and
// measured, and CM only builds DOM near the viewport. Without help it estimates
// an unrendered mermaid block from its LINE COUNT — a ten-line flowchart guessed
// at ten lines tall, where the diagram is several hundred pixels. Every surface
// derived from the height map is wrong by that difference until you scroll to
// it: the scrollbar, the gutter, and the minimap's picture of the document.
//
// Two sources, both FACTS: a height measured after a render, and the intrinsic
// height of a cached SVG. There is deliberately no third, guessing tier — see
// knownMermaidHeight. The background prewarm below is what turns an unknown
// into a fact, by rendering the diagram before anyone scrolls to it.
const heightCache = new Map<string, number>();

/** Record a REAL measured height. Called after a render lands and the browser
 *  has laid it out. Returns whether that changed what knownMermaidHeight
 *  answers, so the caller knows there is something to announce. */
export function recordMermaidHeight(bucket: MermaidBucket, code: string, px: number): boolean {
  if (!(px > 0) || !Number.isFinite(px)) return false;
  const before = knownMermaidHeight(bucket, code);
  heightCache.set(mermaidCacheKey(bucket, code), px);
  return before !== Math.round(px);
}

/** What the live widget adds around the SVG: 8px of padding above and below on
 *  the wrapper, and again on the panel (.cm-lp-mermaid-wrap, .cm-lp-mermaid). */
const WIDGET_CHROME_PX = 32;

/** Mermaid emits `viewBox="X Y W H"`; the SVG then scales to its container's
 *  width, so H is the height at full size and an upper bound below it. X and Y
 *  are 0 only for some types: sequence, git, mindmap, timeline and journey
 *  diagrams all start elsewhere, sometimes at a float small enough to print
 *  with an exponent. Anchored to the root tag, because every arrowhead marker
 *  inside has a viewBox of its own. */
function svgIntrinsicHeight(svg: string): number | null {
  const m = /^\s*<svg\b[^>]*?\sviewBox="[-+\d.e]+ [-+\d.e]+ [-+\d.e]+ ([-+\d.e]+)"/i.exec(svg);
  if (!m) return null;
  const h = parseFloat(m[1]);
  return Number.isFinite(h) && h > 0 ? h : null;
}

/** A KNOWN height, or null. Deliberately never a guess.
 *
 *  A wrong estimate is worse than none. CodeMirror decides what to BUILD from
 *  the height map, so over-estimating pushes its idea of the viewport away from
 *  the real one, and blocks that are actually on screen can go unbuilt —
 *  reserved blank space where a diagram should be, until an interaction forces
 *  the issue. An honest "unknown" leaves CM on its own conservative model,
 *  which is wrong by less and wrong in a direction it already handles. The
 *  background prewarm is what turns unknowns into facts; guessing was never
 *  the mechanism that helped. */
export function knownMermaidHeight(bucket: MermaidBucket, code: string): number | null {
  const key = mermaidCacheKey(bucket, code);
  const measured = heightCache.get(key);
  if (measured) return Math.round(measured);

  const svg = svgCache.get(key);
  if (svg) {
    const intrinsic = svgIntrinsicHeight(svg);
    // Clamped: a tall diagram scaled down to the pane's width does not occupy
    // its intrinsic height, and over-guessing is the failure mode that hurts.
    if (intrinsic) return Math.round(Math.min(intrinsic, 640)) + WIDGET_CHROME_PX;
  }
  return null;
}

/** Render every diagram in `blocks` that is not already cached, on the shared
 *  queue, so heights are known BEFORE the reader scrolls to them. Bounded per
 *  call: a document full of diagrams should warm progressively across idle
 *  slices rather than seize the renderer in one go. */
export function prewarmMermaid(
  bucket: MermaidBucket,
  blocks: string[],
  max = 4,
  onRendered?: () => void,
): number {
  let started = 0;
  for (const code of blocks) {
    if (started >= max) break;
    if (svgCache.has(mermaidCacheKey(bucket, code))) continue;
    started++;
    // queueMermaidRender caches on success and swallows failures into the
    // chain; a diagram that will not render simply stays unknown. onRendered
    // lets the caller act on a height that has just become knowable.
    void queueMermaidRender(bucket, code).then(() => onRendered?.(), () => {});
  }
  return started;
}
