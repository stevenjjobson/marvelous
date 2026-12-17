import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Maximize2 } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { pickMermaidTheme, queueMermaidRender } from '../../lib/mermaid-render';
import { attachPanZoom, type PanZoomHandle } from '../../lib/pan-zoom';

interface MermaidBlockProps {
  code: string;
}

const CTRL_BTN =
  'flex h-[22px] w-[22px] items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-text-primary)] cursor-pointer';

export function MermaidBlock({ code }: MermaidBlockProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<PanZoomHandle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const theme = useAppStore((s) => s.theme);
  const webPictures = useAppStore((s) => s.webPictures);
  const setExpandedDiagram = useAppStore((s) => s.setExpandedDiagram);

  useEffect(() => {
    const viewport = viewportRef.current;
    const layer = layerRef.current;
    if (!viewport || !layer || !code.trim()) return;

    let cancelled = false;

    // Shares one cache and one queue with the live-preview widget and the
    // expand overlay. Preview used to call mermaid.render directly, which made
    // it a third uncoordinated caller of the single global renderer — diagrams
    // could clobber each other when both surfaces painted at once.
    queueMermaidRender(pickMermaidTheme(theme), code)
      .then((svg) => {
        if (cancelled || !layerRef.current) return;
        // innerHTML targets the LAYER — a div React rendered with no children of
        // its own. Writing it into a container React also populated would leave
        // React believing it still owned the nodes this just deleted, and the
        // next unmount would throw NotFoundError out of the commit phase. There
        // is no error boundary, so that is a white screen.
        layerRef.current.innerHTML = svg;
        setError(null);
        try {
          handleRef.current = attachPanZoom(viewport, layer, {
            onChange: (st) => setZoomed(st.scale > 1),
          });
        } catch {
          // A static diagram is an acceptable degradation; a broken pane is not.
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to render diagram');
        }
      });

    return () => {
      cancelled = true;
      handleRef.current?.detach();
      handleRef.current = null;
    };
  }, [code, theme, webPictures]);

  if (error) {
    return (
      <div className="bg-[var(--color-bg-primary)] border border-[var(--color-error)] rounded-[var(--radius-md)] p-4 my-2">
        <p className="text-xs text-[var(--color-error)] font-medium mb-1">Mermaid Error</p>
        <pre className="text-xs text-[var(--color-text-muted)] whitespace-pre-wrap">{error}</pre>
      </div>
    );
  }

  return (
    <div
      ref={viewportRef}
      className="group relative my-3 flex justify-center bg-[var(--color-bg-primary)] rounded-[var(--radius-md)] p-4 overflow-hidden"
    >
      {/* Transform target, sized to the viewport's full content width so the
          SVG's width:100% resolves exactly as it did before this layer existed. */}
      <div ref={layerRef} className="md-mermaid-layer flex-1 min-w-0" />
      <div className="absolute top-1 right-1 z-10 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        {zoomed && (
          <button onClick={() => handleRef.current?.reset()} title="Reset zoom" className={CTRL_BTN}>
            <RotateCcw size={12} />
          </button>
        )}
        <button
          onClick={() => setExpandedDiagram({ code, mermaidTheme: pickMermaidTheme(theme) })}
          title="Expand diagram"
          className={CTRL_BTN}
        >
          <Maximize2 size={12} />
        </button>
      </div>
    </div>
  );
}
