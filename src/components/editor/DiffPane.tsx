import { useRef, useMemo, useCallback } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView, Decoration, type DecorationSet, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import { layoutMinimap } from './minimap';
import { editorLanguageForPath, type CompareState } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { editorTheme } from './MarkdownEditor';
import { cleanForDiff, computeLineDiff, computeLineMaps } from '../../lib/diff';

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
  ], [aChanged, minimapEnabled, isCode]);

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
                view.scrollDOM.addEventListener('scroll', () => syncScroll('left'));
              }}
              readOnly
              theme="none"
              basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: false }}
            />
          </div>
        </div>
        {/* Divider as its OWN element — a border on either pane would steal
            1px from that pane's text surface and desync the wrap widths. */}
        <div className="w-px shrink-0 bg-[var(--color-border)]" />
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
