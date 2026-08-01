import { useRef, useMemo, useCallback, useState, useEffect } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView, Decoration, type DecorationSet, ViewPlugin, type ViewUpdate, GutterMarker, gutterLineClass } from '@codemirror/view';
import { RangeSet, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state';
import { ChevronLeft } from 'lucide-react';
import { layoutMinimap } from './minimap';
import { useEditorStore, editorLanguageForPath, type CompareState } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { editorTheme } from './MarkdownEditor';
import { cleanForDiff, computeLineDiff, computeLineMaps, computeHunks, applyHunk, type Hunk } from '../../lib/diff';
import { stripDfdLayers } from '../../lib/dfd';

// ── Module-level constants (never recreated) ──

const mdLang = markdown({ base: markdownLanguage });

const diffColors = EditorView.theme({
  '.cm-diff-added': {
    backgroundColor: 'color-mix(in srgb, var(--color-success) 12%, transparent)',
  },
  '.cm-diff-removed': {
    backgroundColor: 'color-mix(in srgb, var(--color-error) 12%, transparent)',
  },
  // Side-by-side alignment depends on both text surfaces being EQUAL width —
  // wrapped prose re-wraps on any delta, so even unchanged paragraphs take
  // different heights and the scroll sync/minimap math drifts. Two of the
  // three width thieves are neutralized here: reserve the scrollbar gutter
  // whether or not this pane overflows, and pin the line-number gutter so
  // differing digit counts can't change the wrap width. (The third — the
  // divider border — is a standalone element in the layout, not a border.)
  '.cm-scroller': {
    scrollbarGutter: 'stable',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '5ch',
  },
  // Hunk-hover gutter highlight. Color + background ONLY — a font-weight
  // change could widen the gutter digits and desync the wrap widths.
  '.cm-lineNumbers .cm-gutterElement.cm-hunkHover': {
    color: 'var(--color-accent)',
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 18%, transparent)',
  },
});

// ── Hunk-hover gutter highlight ──
// Hovering a transfer button highlights the hunk's line numbers in BOTH
// panes (a-range left, b-range right) so the user sees exactly which lines
// the apply would touch. Effect-driven so hover never reconfigures the
// views: TransferBar dispatches, this field provides gutterLineClass.
// count===0 (the empty side of an add/remove) highlights nothing there.

const setHunkHover = StateEffect.define<{ from: number; count: number } | null>();

const hunkHoverMarker = new (class extends GutterMarker {
  elementClass = 'cm-hunkHover';
})();

const hunkHoverField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    for (const e of tr.effects) {
      if (e.is(setHunkHover)) {
        if (!e.value || e.value.count === 0) return RangeSet.empty;
        const doc = tr.state.doc;
        const first = Math.max(1, Math.min(e.value.from, doc.lines));
        const last = Math.min(e.value.from + e.value.count - 1, doc.lines);
        const b = new RangeSetBuilder<GutterMarker>();
        for (let ln = first; ln <= last; ln++) {
          const line = doc.line(ln);
          b.add(line.from, line.from, hunkHoverMarker);
        }
        return b.finish();
      }
    }
    return set.map(tr.changes);
  },
  provide: (f) => gutterLineClass.from(f),
});

// Base extensions shared by both editors — stable references, never recreated.
// Line wrapping is per-file-type (added in the component): prose (markdown/
// yaml) wraps for readability — its minimap overlay is proportional-only,
// since the overlay maps one canvas row per DOC line; code diffs stay
// unwrapped (IDE norm), which keeps their minimap overlay exact.
const baseExtensions: Extension[] = [
  mdLang,
  editorTheme,
  diffColors,
  hunkHoverField,
];

// ── Diff computation: shared helpers in src/lib/diff.ts (also used by the
// save panel's impact line, so both surfaces agree on cleaning). ──

function makeDiffPlugin(changedLines: Set<number>, cssClass: string) {
  const deco = Decoration.line({ class: cssClass });
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = this.build(view); }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = this.build(update.view);
      }
      build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const totalLines = view.state.doc.lines;
        for (let i = 1; i <= totalLines; i++) {
          if (changedLines.has(i)) {
            try {
              const line = view.state.doc.line(i);
              builder.add(line.from, line.from, deco);
            } catch {
              // Line no longer exists (doc changed between diff computation and render)
            }
          }
        }
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations }
  );
}

// ── Transfer bar ──

// Center column width. Both panes are flex-1 min-w-0, so widening the
// standalone divider into this column shrinks them SYMMETRICALLY — the
// equal-width invariant above still holds (it steals from neither pane).
const BAR_W = 24;

/** Per-hunk `←` buttons between the panes: copy the right/commit block into
 *  the current document. Positions come from the LEFT pane's line geometry
 *  (block.top − scrollTop is self-consistent with what CM actually paints,
 *  estimated heights included — and near-viewport blocks are always
 *  measured). The parent re-renders this on every rAF-coalesced
 *  scroll/geometry tick; the whole position pass is fail-soft. */
function TransferBar({ view, hunks, onApply, onHover }: {
  view: EditorView | null;
  hunks: Hunk[];
  onApply: (h: Hunk) => void;
  onHover: (h: Hunk | null) => void;
}) {
  let buttons: { hunk: Hunk; y: number; idx: number }[] = [];
  try {
    if (view) {
      const doc = view.state.doc;
      const scrollTop = view.scrollDOM.scrollTop;
      const viewH = view.scrollDOM.clientHeight;
      buttons = hunks.flatMap((hunk, idx) => {
        // 'add' hunks have an empty a-range: aFrom is the insertion point
        // (content lands BEFORE that line), which for an EOF append can be
        // doc.lines+1 — clamp and center on the seam edge instead of a span.
        const startLn = Math.min(Math.max(1, hunk.aFrom), doc.lines);
        const startBlock = view.lineBlockAt(doc.line(startLn).from);
        const top = hunk.aCount > 0 || hunk.aFrom <= doc.lines
          ? startBlock.top
          : startBlock.bottom;
        const endLn = hunk.aCount > 0
          ? Math.min(hunk.aFrom + hunk.aCount - 1, doc.lines)
          : startLn;
        const bottom = hunk.aCount > 0
          ? view.lineBlockAt(doc.line(endLn).from).bottom
          : top;
        const y = (top + bottom) / 2 - scrollTop;
        // Viewport culling. Known v1 edge: a hunk taller than the viewport
        // has an off-screen midpoint, so its button culls away.
        return y > -16 && y < viewH + 16 ? [{ hunk, y, idx }] : [];
      });
    }
  } catch {
    buttons = []; // CM mid-measure / doc mid-swap — hide, next tick recovers
  }

  return (
    <div
      className="relative shrink-0 overflow-hidden bg-[var(--color-bg-secondary)] border-x border-[var(--color-border)]"
      style={{ width: BAR_W }}
    >
      {buttons.map(({ hunk, y, idx }) => (
        <button
          key={idx} // hunk arrays are replaced wholesale on recompute
          className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-[22px] h-[22px] flex items-center justify-center rounded text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)] cursor-pointer"
          style={{ top: y }}
          title={
            hunk.kind === 'add' ? 'Insert this block from the right side'
            : hunk.kind === 'remove' ? 'Delete this block (match the right side)'
            : 'Replace this block with the right side'
          }
          onMouseEnter={() => onHover(hunk)}
          onMouseLeave={() => onHover(null)}
          onClick={() => { onHover(null); onApply(hunk); }}
        >
          <ChevronLeft size={18} strokeWidth={2.5} />
        </button>
      ))}
    </div>
  );
}

// ── Component ──

export function DiffPane({ compare }: { compare: CompareState }) {
  const leftViewRef = useRef<EditorView | null>(null);
  const rightViewRef = useRef<EditorView | null>(null);
  const syncing = useRef(false);

  const toContent = useMemo(() => cleanForDiff(compare.toContent), [compare.toContent]);
  const fromContent = useMemo(() => cleanForDiff(compare.fromContent), [compare.fromContent]);

  // Compute diff line sets
  const { aChanged, bChanged } = useMemo(
    () => computeLineDiff(toContent, fromContent),
    [toContent, fromContent]
  );
  // Line-correspondence maps for scroll alignment — same Myers walk as the
  // decorations, so "which line faces which" agrees with the green/red bands.
  const lineMaps = useMemo(
    () => computeLineMaps(toContent, fromContent),
    [toContent, fromContent]
  );
  const lineMapsRef = useRef(lineMaps);
  lineMapsRef.current = lineMaps;
  // Transfer-bar hunks — same Myers walk again, so buttons agree with the
  // bands, the maps, and each other on hunk boundaries.
  const hunks = useMemo(
    () => computeHunks(toContent, fromContent),
    [toContent, fromContent]
  );

  // Transfer-bar tick: ONE rAF coalescer for both wake sources (left-pane
  // scroll + CM geometry/doc updates — geometryChanged fires every scroll
  // frame too, so an unthrottled bump would double-render per frame).
  const [, setBarTick] = useState(0);
  const barRaf = useRef(0);
  const bumpBar = useCallback(() => {
    cancelAnimationFrame(barRaf.current);
    barRaf.current = requestAnimationFrame(() => setBarTick((t) => t + 1));
  }, []);
  useEffect(() => () => cancelAnimationFrame(barRaf.current), []);
  // TransferBar needs the left view as STATE — a ref never re-renders the
  // bar when the view finally mounts.
  const [leftView, setLeftView] = useState<EditorView | null>(null);

  // Apply a hunk: copy the commit block into the current document, routed
  // through the tab store (the panes are read-only mirrors). The pane
  // live-tracks the tab, so diff/hunks/offsets recompute before the next
  // click can land; applyHunk's null guard covers the one-frame race.
  // Snapshot-on-first-apply backs the toolbar's "Restore pre-transfer
  // content" (the diff view unmounts the editor — CM history can't carry
  // this undo).
  const applyHunkToTab = useCallback((hunk: Hunk) => {
    const store = useEditorStore.getState();
    const tab = store.tabs.find((t) => t.path === compare.path);
    if (!tab) return;
    // Debug assertion — the DFD half of the tab's always-clean invariant.
    // (EOL is deliberately NOT asserted: an untouched CRLF tab legitimately
    // differs from cleanForDiff output, and writing the LF result back is
    // behaviorally identical to any first keystroke, which LF-normalizes
    // the whole doc.)
    if (stripDfdLayers(compare.toContent) !== compare.toContent) {
      console.warn('DiffPane: tab content is not DFD-clean — hunk apply skipped');
      return;
    }
    const next = applyHunk(toContent, fromContent, hunk);
    if (next === null) return;
    store.snapshotPreTransfer(compare.path, tab.content, !!tab.dirty);
    store.updateTabContent(compare.path, next);
  }, [compare.path, compare.toContent, toContent, fromContent]);

  // Hover → highlight the hunk's line numbers in both gutters. Refs suffice
  // (CM repaints itself on dispatch — no React re-render involved).
  const hoverHunk = useCallback((hunk: Hunk | null) => {
    try {
      leftViewRef.current?.dispatch({
        effects: setHunkHover.of(hunk ? { from: hunk.aFrom, count: hunk.aCount } : null),
      });
      rightViewRef.current?.dispatch({
        effects: setHunkHover.of(hunk ? { from: hunk.bFrom, count: hunk.bCount } : null),
      });
    } catch { /* fail-soft: view mid-teardown */ }
  }, []);

  // Diff plugins + minimap ride the extensions prop — @uiw/react-codemirror
  // reconfigures the view itself whenever the prop identity changes
  // (compartment dispatch against a ref'd view races view creation on
  // first mount). Minimap colors are CSS var
  // NAMES, resolved inside its draw — no theme dep needed here. Prose wraps
  // for readability; code diffs stay unwrapped.
  const minimapEnabled = useAppStore((s) => s.minimapEnabled);
  const isCode = editorLanguageForPath(compare.path) === 'code';

  const leftExtensions = useMemo(() => [
    ...baseExtensions,
    ...(isCode ? [] : [EditorView.lineWrapping]),
    makeDiffPlugin(aChanged, 'cm-diff-added'),
    ...(minimapEnabled ? [layoutMinimap({ changed: aChanged, colorVar: '--color-success' })] : []),
    // Transfer-bar wake source: CM's idle measure refinement fires NO scroll
    // event, so scroll listening alone leaves buttons on stale estimated
    // positions. bumpBar is identity-stable — no extra memo dep.
    EditorView.updateListener.of((u) => {
      if (u.geometryChanged || u.docChanged) bumpBar();
    }),
  ], [aChanged, minimapEnabled, isCode, bumpBar]);

  const rightExtensions = useMemo(() => [
    ...baseExtensions,
    ...(isCode ? [] : [EditorView.lineWrapping]),
    makeDiffPlugin(bChanged, 'cm-diff-removed'),
    ...(minimapEnabled ? [layoutMinimap({ changed: bChanged, colorVar: '--color-error' })] : []),
  ], [bChanged, minimapEnabled, isCode]);

  // Synchronized scrolling between the two CM scrollers. The editors are
  // their OWN scroll containers (height=100%, no outer overflow div) —
  // required for the minimap's click/drag-to-scroll, which writes
  // view.scrollDOM.scrollTop and no-ops if an ancestor scrolls instead.
  //
  // Anchored by DOCUMENT POSITION, not raw pixels: CM only measures lines
  // it has rendered — off-screen wrapped-prose heights are estimates, each
  // pane's estimate error accumulates differently with depth, and a raw
  // scrollTop mirror reproduces that error as a misalignment that GROWS as
  // you scroll (measured on ui.md, 2026-07-29). The top visible line maps
  // through the diff's line-correspondence (NOT line N → line N — after an
  // insertion/deletion every later line number shifts, and the naive map
  // was measurably off by the delta from ~the first hunk down). Identical
  // regions pin exactly; changed regions align to their counterpart hunk.
  const syncScroll = useCallback((from: 'left' | 'right') => {
    if (syncing.current) return;
    const src = from === 'left' ? leftViewRef.current : rightViewRef.current;
    const dst = from === 'left' ? rightViewRef.current : leftViewRef.current;
    if (!src || !dst) return;
    syncing.current = true;
    const anchor = () => {
      try {
        // Live read each pass — the user may still be scrolling src.
        const top = src.scrollDOM.scrollTop;
        const block = src.lineBlockAtHeight(top);
        const line = src.state.doc.lineAt(block.from).number;
        const frac = block.height > 0 ? (top - block.top) / block.height : 0;
        const map = from === 'left' ? lineMapsRef.current.aToB : lineMapsRef.current.bToA;
        const mapped = map[Math.min(line, map.length - 1)] ?? line;
        const dstLine = dst.state.doc.line(Math.max(1, Math.min(mapped, dst.state.doc.lines)));
        const dstBlock = dst.lineBlockAt(dstLine.from);
        dst.scrollDOM.scrollTop = dstBlock.top + frac * dstBlock.height;
      } catch {
        dst.scrollDOM.scrollTop = src.scrollDOM.scrollTop; // fail-soft: pixel mirror
      }
    };
    anchor();
    // Settle passes: the first placement may land on ESTIMATED heights in a
    // region the follower has not rendered yet; each subsequent frame CM has
    // measured more real geometry, so re-anchoring converges. Three frames
    // covers CM's write→measure cycle (one was intermittently short).
    let settles = 3;
    const settle = () => {
      anchor();
      if (--settles > 0) requestAnimationFrame(settle);
      else requestAnimationFrame(() => { syncing.current = false; });
    };
    requestAnimationFrame(settle);
  }, []);

  return (
    // flex-1 min-w-0: this renders inside EditorPane's flex row — without a
    // grow claim the pane's width collapses to content (the absolute-inset
    // editor wrappers contribute ZERO intrinsic width).
    <div className="flex-1 min-w-0 h-full flex flex-col">
      {/* Header: left = current (green), right = commit (red) */}
      <div className="flex border-b border-[var(--color-border)] text-[9px] shrink-0">
        <div className="flex-1 px-3 py-1.5 text-[var(--color-success)] font-mono truncate border-r border-[var(--color-border)]">
          {compare.toLabel}
        </div>
        {/* Spacer over the transfer-bar column so labels align with panes. */}
        <div className="shrink-0" style={{ width: BAR_W }} />
        <div className="flex-1 px-3 py-1.5 text-[var(--color-error)] font-mono truncate">
          {compare.fromLabel}
        </div>
      </div>
      {/* Two editors side by side. Each pane is `relative` with an
          absolute-inset inner so the CM percentage-height chain gets a
          DEFINITE height (percentage heights inside flex children are the
          classic CM zero-height/measure-loop trap). */}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 min-w-0 relative">
          <div className="absolute inset-0 overflow-hidden">
            <CodeMirror
              value={toContent}
              extensions={leftExtensions}
              height="100%"
              className="h-full"
              onCreateEditor={(view) => {
                leftViewRef.current = view;
                setLeftView(view);
                view.scrollDOM.addEventListener('scroll', () => {
                  syncScroll('left');
                  bumpBar();
                });
              }}
              readOnly
              theme="none"
              basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: false }}
            />
          </div>
        </div>
        {/* Center column as its OWN element (was the 1px divider) — a border
            on either pane would steal from that pane's text surface and
            desync the wrap widths; a standalone column steals from neither. */}
        <TransferBar view={leftView} hunks={hunks} onApply={applyHunkToTab} onHover={hoverHunk} />
        <div className="flex-1 min-w-0 relative">
          <div className="absolute inset-0 overflow-hidden">
            <CodeMirror
              value={fromContent}
              extensions={rightExtensions}
              height="100%"
              className="h-full"
              onCreateEditor={(view) => {
                rightViewRef.current = view;
                view.scrollDOM.addEventListener('scroll', () => syncScroll('right'));
              }}
              readOnly
              theme="none"
              basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: false }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
