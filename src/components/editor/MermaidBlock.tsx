import { useEffect, useRef, useState } from 'react';
import mermaid from 'mermaid';
import { useAppStore } from '../../stores/appStore';
import type { ThemeName } from '../../lib/types';

let mermaidCounter = 0;

// Theme names that have a light background. Used to pick mermaid's 'default'
// (light) vs 'dark' theme so diagrams remain readable. Update this list if
// you add another light theme to src/themes/.
const LIGHT_THEMES: ThemeName[] = ['forge-light', 'paper'];

function pickMermaidTheme(theme: ThemeName): 'default' | 'dark' {
  return LIGHT_THEMES.includes(theme) ? 'default' : 'dark';
}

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

    // Mermaid's initialize is global. Re-call it with the right theme on every
    // render (cheap) so a theme switch immediately re-styles diagrams.
    mermaid.initialize({
      startOnLoad: false,
      theme: pickMermaidTheme(theme),
      securityLevel: 'strict',
    });

    // Each render needs a unique id otherwise mermaid reuses a stale element.
    const renderId = `mermaid-${++mermaidCounter}`;

    mermaid
      .render(renderId, code)
      .then(({ svg }) => {
        if (!cancelled && containerRef.current) {
          containerRef.current.innerHTML = svg;
          setError(null);
        }
      })
      .catch((err) => {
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
