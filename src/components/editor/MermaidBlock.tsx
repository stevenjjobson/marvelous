import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../stores/appStore';
import { pickMermaidTheme, queueMermaidRender } from '../../lib/mermaid-render';

interface MermaidBlockProps {
  code: string;
}

export function MermaidBlock({ code }: MermaidBlockProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const theme = useAppStore((s) => s.theme);

  useEffect(() => {
    if (!containerRef.current || !code.trim()) return;

    let cancelled = false;

    // Shares one cache and one queue with the live-preview widget and the
    // expand overlay. Preview used to call mermaid.render directly, which made
    // it a third uncoordinated caller of the single global renderer — diagrams
    // could clobber each other when both surfaces painted at once.
    queueMermaidRender(pickMermaidTheme(theme), code)
      .then((svg) => {
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = svg;
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to render diagram');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, theme]);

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
      ref={containerRef}
      className="my-3 flex justify-center bg-[var(--color-bg-primary)] rounded-[var(--radius-md)] p-4 overflow-x-auto"
    />
  );
}
