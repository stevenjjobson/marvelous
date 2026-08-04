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

export type MermaidBucket = 'default' | 'dark';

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
  return `${bucket}|${code}`;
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
  mermaid.initialize({ startOnLoad: false, theme: bucket, securityLevel: 'strict' });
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
