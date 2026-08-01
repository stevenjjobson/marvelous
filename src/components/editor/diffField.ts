import { StateField, StateEffect, RangeSetBuilder, type EditorState } from '@codemirror/state';
import { EditorView, Decoration, type DecorationSet } from '@codemirror/view';

/**
 * Effect-driven diff-line state for the compare panes.
 *
 * Why a StateField instead of extension-identity delivery: the diff line
 * sets change on EVERY keystroke once the left pane is editable, and an
 * extensions-prop identity change makes @uiw/react-codemirror dispatch a
 * FULL reconfigure — tearing down and rebuilding the minimap canvas and
 * every plugin per keystroke, and (via the rebuilt history()) wiping undo.
 * A pure effect dispatch updates decorations with none of that.
 *
 * ONE static field serves both panes: StateField values are per-EditorState,
 * and a single importable identity is what lets minimap.ts read the changed
 * lines without knowing which pane it lives in. The CSS class rides the
 * effect (cm-diff-added left / cm-diff-removed right).
 *
 * Keep this module a leaf (imports only @codemirror/*) — minimap.ts and
 * DiffPane.tsx both import it, so any app import here would cycle.
 */

export interface DiffLinesValue {
  /** 1-based changed lines. Stale between a doc change and the next effect
   *  (the React recompute lag) — readers must treat it as advisory; the
   *  minimap's typing debounce covers the gap. */
  lines: ReadonlySet<number>;
  deco: DecorationSet;
}

export const setDiffLines = StateEffect.define<{
  lines: ReadonlySet<number>;
  cssClass: string;
}>();

const EMPTY: DiffLinesValue = { lines: new Set(), deco: Decoration.none };

function buildDeco(
  state: EditorState,
  lines: ReadonlySet<number>,
  cssClass: string,
): DecorationSet {
  const deco = Decoration.line({ class: cssClass });
  const b = new RangeSetBuilder<Decoration>();
  // computeLineDiff inserts ascending, but RangeSetBuilder requires ordered
  // adds — sort defensively rather than depend on Set iteration order.
  for (const ln of [...lines].sort((x, y) => x - y)) {
    if (ln < 1 || ln > state.doc.lines) continue;
    const from = state.doc.line(ln).from;
    b.add(from, from, deco);
  }
  return b.finish();
}

export const diffLinesField = StateField.define<DiffLinesValue>({
  create: () => EMPTY,
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(setDiffLines)) {
        // Rebuild BOTH members against the post-change doc.
        return { lines: e.value.lines, deco: buildDeco(tr.state, e.value.lines, e.value.cssClass) };
      }
    }
    // Doc change without the effect (a keystroke, before React recomputes):
    // decorations track the edit positionally; `lines` goes stale until the
    // next effect. Returning a fresh object ONLY on real change keeps the
    // minimap's identity comparison exact.
    return tr.docChanged ? { lines: v.lines, deco: v.deco.map(tr.changes) } : v;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
