/** Widest a single table cell may grow before its text wraps, in `ch`.
 *
 *  This constant IS the wide-table policy, and both render surfaces (the
 *  live-preview widget in MarkdownEditor and the Preview renderer) read it.
 *
 *  Tables size to their natural unwrapped content and scroll horizontally
 *  inside their own box, so a many-narrow-column table keeps its rows
 *  aligned and scannable instead of being compressed into wrapped mush —
 *  CSS auto table layout otherwise always shrinks a table to fit its
 *  container, which is why the overflow-x that has been on these elements
 *  all along never had anything to scroll. This cap is what stops the
 *  opposite failure: one cell holding a full sentence dragging the table out
 *  to several thousand pixels. Past the cap, that cell alone wraps.
 *
 *  Deliberately a single named constant rather than a number inlined into a
 *  CSS rule: a planned DFD extension records per-object display settings in
 *  a footer block below the gist layer, and a user-set column width would
 *  override exactly here — one injection point, nothing to restructure.
 */
export const TABLE_CELL_MAX_CH = 40;
