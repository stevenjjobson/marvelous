import { useRef, useMemo, useCallback } from 'react';
import { diffLines } from 'diff';
import CodeMirror from '@uiw/react-codemirror';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView, Decoration, type DecorationSet, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import { layoutMinimap } from './minimap';
import { editorLanguageForPath, type CompareState } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { editorTheme } from './MarkdownEditor';
import { normalizeEol, stripDfdLayers } from '../../lib/dfd';

// ── Module-level constants (never recreated) ──

const mdLang = markdown({ base: markdownLanguage });

const diffColors = EditorView.theme({
  '.cm-diff-added': {
    backgroundColor: 'color-mix(in srgb, var(--color-success) 12%, transparent)',
  },
  '.cm-diff-removed': {
    backgroundColor: 'color-mix(in srgb, var(--color-error) 12%, transparent)',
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

// ── Diff computation ──

/** Positional line diff via jsdiff's Myers algorithm. */
function computeLineDiff(a: string, b: string): { aChanged: Set<number>; bChanged: Set<number> } {
  const aChanged = new Set<number>();
  const bChanged = new Set<number>();
  let aLine = 1;
  let bLine = 1;
  for (const part of diffLines(a, b)) {
    const count = part.count ?? 0;
    if (part.removed) {
      for (let i = 0; i < count; i++) aChanged.add(aLine + i);
      aLine += count;
    } else if (part.added) {
      for (let i = 0; i < count; i++) bChanged.add(bLine + i);
      bLine += count;
    } else {
      aLine += count;
      bLine += count;
    }
  }
  return { aChanged, bChanged };
}

// Compare HUMAN content only: strip DFD layers (the git-blob side never
// crosses the tab boundary, so it arrives raw) and normalize EOL — an
// edited tab is LF while blobs may be CRLF; unnormalized, every line
// diffs as changed.
const clean = (s: string) => normalizeEol(stripDfdLayers(s));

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

  const toContent = useMemo(() => clean(compare.toContent), [compare.toContent]);
  const fromContent = useMemo(() => clean(compare.fromContent), [compare.fromContent]);

  // Compute diff line sets
  const { aChanged, bChanged } = useMemo(
    () => computeLineDiff(toContent, fromContent),
    [toContent, fromContent]
  );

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
  const syncScroll = useCallback((from: 'left' | 'right') => {
    if (syncing.current) return;
    const src = from === 'left' ? leftViewRef.current : rightViewRef.current;
    const dst = from === 'left' ? rightViewRef.current : leftViewRef.current;
    if (!src || !dst) return;
    syncing.current = true;
    dst.scrollDOM.scrollTop = src.scrollDOM.scrollTop;
    requestAnimationFrame(() => { syncing.current = false; });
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
        <div className="flex-1 min-w-0 relative border-r border-[var(--color-border)]">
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
