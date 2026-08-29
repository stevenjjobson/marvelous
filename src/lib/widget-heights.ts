// Measured heights for live-preview block widgets, remembered per session.
//
// CodeMirror builds DOM only near the viewport, so for most of a document a
// replacing widget has never existed and its height is whatever WidgetType
// reports. The default is "unknown", which sends CM to its own model: the
// block's LINE COUNT. That model is fine for text and badly wrong for widgets
// — an image is one source line and renders hundreds of pixels tall, a table is
// N lines and renders taller than N. Everything drawn from the height map
// inherits the error: the scrollbar, the gutter, and the minimap's picture of
// the document, which is where it shows up most because the minimap is the one
// surface that draws content it cannot see.
//
// So each widget banks its real height the first time it is measured, and
// reports it from then on. This converges rather than guesses: a height here is
// always a fact the browser produced, never an approximation, and a widget
// never seen simply stays unknown and leaves CM on its default.
//
// Mermaid keeps its own cache in mermaid-render.ts, because a diagram's height
// can also be derived from a cached SVG's viewBox without ever mounting it —
// knowledge this module has no equivalent of.

const heights = new Map<string, number>();

/** Bank a height the browser actually produced. */
export function recordWidgetHeight(key: string, px: number): void {
  if (px > 0 && Number.isFinite(px)) heights.set(key, px);
}

/** The banked height, or null when this widget has never been measured. Callers
 *  should report -1 to CodeMirror for null rather than substituting a guess —
 *  an over-estimate moves CM's idea of the viewport away from the real one and
 *  can leave on-screen blocks unbuilt. */
export function knownWidgetHeight(key: string): number | null {
  const px = heights.get(key);
  return px ? Math.round(px) : null;
}
