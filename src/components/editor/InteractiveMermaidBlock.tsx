// InteractiveMermaidBlock — a Mermaid renderer with clickable nodes.
//
// Mermaid supports `click nodeId "action"` directives that normally
// invoke a JS callback on click. Under `securityLevel: 'strict'` (which
// we use everywhere else for XSS safety) those callbacks are blocked.
// This component renders with strict mode unchanged and attaches click
// handlers via a post-render DOM walk instead — finding `g.node`
// elements in the rendered SVG and wiring native onClick listeners to
// them based on the directives parsed out of the source.
//
// Phase F of the WORK home redesign (2026-04-22). Consumed by
// ProjectCreationTab and SessionHandlingTab.

import { useEffect, useMemo, useRef, useState } from 'react';
import mermaid from 'mermaid';
import { useAppStore } from '../../stores/appStore';
import type { ThemeName } from '../../lib/types';

let interactiveMermaidCounter = 0;

const LIGHT_THEMES: ThemeName[] = ['forge-light', 'paper'];

function pickMermaidTheme(theme: ThemeName): 'default' | 'dark' {
  return LIGHT_THEMES.includes(theme) ? 'default' : 'dark';
}

/** Regex that matches a single Mermaid click directive.
 *  Example: `click A "open:src-tauri/src/commands/project_commands.rs"` */
const CLICK_DIRECTIVE_RE = /^\s*click\s+(\S+)\s+"([^"]+)"\s*$/;

/** Parse click directives out of a Mermaid source block and return
 *  both the stripped code (safe to hand to `mermaid.render`) and the
 *  extracted nodeId→action map. We DO keep the directives in the
 *  source so Mermaid sees them and preserves node IDs consistently —
 *  they just don't fire callbacks under strict mode. */
function extractClickActions(code: string): Map<string, string> {
  const actions = new Map<string, string>();
  for (const line of code.split('\n')) {
    const match = line.match(CLICK_DIRECTIVE_RE);
    if (match) {
      const [, nodeId, action] = match;
      actions.set(nodeId, action);
    }
  }
  return actions;
}

/** Walk the rendered SVG, find nodes whose id looks like
 *  `flowchart-<nodeId>-<n>` for a nodeId in our action map, and attach
 *  an onClick listener calling `onNodeClick(nodeId, action)`.
 *  Returns a cleanup function that removes the listeners. */
function wireNodeClicks(
  root: HTMLElement,
  actions: Map<string, string>,
  onNodeClick: (nodeId: string, action: string) => void,
): () => void {
  const cleanups: Array<() => void> = [];

  // Mermaid emits nodes as `<g class="node ..." id="flowchart-<nodeId>-<n>">`.
  // Also check for older shapes: `id="<nodeId>"` on the node itself, or
  // the data-id attribute. The flowchart- prefix is the v11 convention.
  const candidates = root.querySelectorAll<SVGElement>('g.node, g[id^="flowchart-"]');

  candidates.forEach((el) => {
    const idAttr = el.getAttribute('id') ?? '';
    // Strip the "flowchart-" prefix and the trailing "-<n>" counter.
    let nodeId: string | null = null;
    const match = idAttr.match(/^flowchart-(.+?)-\d+$/);
    if (match) {
      nodeId = match[1];
    } else if (actions.has(idAttr)) {
      nodeId = idAttr;
    }
    if (!nodeId || !actions.has(nodeId)) return;

    const action = actions.get(nodeId)!;

    const handler = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      onNodeClick(nodeId!, action);
    };

    el.style.cursor = 'pointer';
    el.setAttribute('data-marvelous-action', action);
    el.addEventListener('click', handler);
    cleanups.push(() => el.removeEventListener('click', handler));
  });

  return () => cleanups.forEach((c) => c());
}

export interface InteractiveMermaidBlockProps {
  code: string;
  /** Called with the `(nodeId, action)` pair when a wired node is clicked.
   *  `action` is the raw string from the `click` directive (e.g.
   *  `"open:src-tauri/src/commands/project_commands.rs"`). The parent
   *  is responsible for parsing the action and dispatching — see
   *  `lib/mermaidClickBridge.ts` for the canonical dispatcher. */
  onNodeClick?: (nodeId: string, action: string) => void;
}

export function InteractiveMermaidBlock({ code, onNodeClick }: InteractiveMermaidBlockProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const theme = useAppStore((s) => s.theme);

  // Parse actions once per code change — used both for label surfacing
  // in tooltips (not done yet) and for the post-render wire-up.
  const actions = useMemo(() => extractClickActions(code), [code]);

  useEffect(() => {
    if (!containerRef.current || !code.trim()) return;

    let cancelled = false;
    let clickCleanup: (() => void) | null = null;

    mermaid.initialize({
      startOnLoad: false,
      theme: pickMermaidTheme(theme),
      securityLevel: 'strict',
    });

    const renderId = `interactive-mermaid-${++interactiveMermaidCounter}`;

    mermaid
      .render(renderId, code)
      .then(({ svg }) => {
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = svg;
        setError(null);

        if (onNodeClick && actions.size > 0) {
          clickCleanup = wireNodeClicks(containerRef.current, actions, onNodeClick);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to render diagram');
        }
      });

    return () => {
      cancelled = true;
      if (clickCleanup) clickCleanup();
    };
  }, [code, theme, actions, onNodeClick]);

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
