// Full-window diagram viewer. The inline panel is bound to the editor column's
// width, so a wide architecture diagram fits itself down to illegibility there;
// this gives it the window instead, with a bare wheel zooming (no modifier —
// the overlay owns the whole viewport, so nothing else wants the wheel).
//
// Lazy-loaded and mounted only while a diagram is open: it reaches the mermaid
// renderer, and anything statically reachable from App would drag that ~550KB
// module into the startup chunk.

import { useEffect, useRef, useState } from 'react';
import { X, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { queueMermaidRender, type MermaidBucket } from '../../lib/mermaid-render';
import { attachPanZoom, type PanZoomHandle } from '../../lib/pan-zoom';
import { getActiveEditorView } from './editorViewRef';

export function DiagramOverlay({ code, mermaidTheme }: { code: string; mermaidTheme: MermaidBucket }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<PanZoomHandle | null>(null);
  const setExpandedDiagram = useAppStore((s) => s.setExpandedDiagram);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  // Closing returns the caret to the editor: opening this from a widget button
  // takes focus out of .cm-content, and without this the user's next keystroke
  // would go nowhere.
  const close = () => {
    setExpandedDiagram(null);
    getActiveEditorView()?.focus();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    const viewport = viewportRef.current;
    const layer = layerRef.current;
    if (!viewport || !layer) return;

    let cancelled = false;
    // Same queue and cache as the inline surfaces — usually a straight hit,
    // since the diagram being expanded has just been rendered.
    queueMermaidRender(mermaidTheme, code)
      .then((svg) => {
        if (cancelled || !layerRef.current) return;
        layerRef.current.innerHTML = svg;
        setError(null);
        try {
          handleRef.current = attachPanZoom(viewport, layer, {
            requireModifier: false,
            onChange: (st) => setZoomed(st.scale > 1),
          });
        } catch { /* static diagram beats a broken overlay */ }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to render diagram');
      });

    return () => {
      cancelled = true;
      handleRef.current?.detach();
      handleRef.current = null;
    };
  }, [code, mermaidTheme]);

  return (
    <div
      onClick={close}
      className="fixed inset-0 bg-[var(--color-bg-overlay,rgba(0,0,0,0.5))] z-50 flex items-center justify-center"
    >
      {/* This is the pan viewport — it clips, and pan/zoom measures against it. */}
      <div
        ref={viewportRef}
        onClick={(e) => e.stopPropagation()}
        className="relative w-[92vw] h-[88vh] flex bg-[var(--color-bg-primary)] border border-[var(--color-border)] rounded-[var(--radius-md)] overflow-hidden"
      >
        {error ? (
          <div className="m-auto max-w-[60ch] p-6">
            <p className="text-xs text-[var(--color-error)] font-medium mb-1">Mermaid Error</p>
            <pre className="text-xs text-[var(--color-text-muted)] whitespace-pre-wrap">{error}</pre>
          </div>
        ) : (
          /* self-start, not stretched: pan/zoom measures this element, and a
             layer stretched to the viewport's fixed 88vh would report a tall
             diagram as fitting — no way to pan down to the rest of it. */
          <div ref={layerRef} className="md-mermaid-layer md-mermaid-expanded self-start flex-1 min-w-0 p-6" />
        )}

        <div className="absolute top-2 right-2 z-10 flex gap-1.5">
          {zoomed && (
            <button
              onClick={() => handleRef.current?.reset()}
              title="Reset zoom"
              className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-text-primary)] cursor-pointer"
            >
              <RotateCcw size={14} />
            </button>
          )}
          <button
            onClick={close}
            title="Close (Esc)"
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-text-primary)] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
