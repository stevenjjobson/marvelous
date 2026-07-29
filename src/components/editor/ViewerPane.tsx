import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { ExternalLink } from 'lucide-react';
import type { EditorTab } from '../../lib/types';
import { assetUrlForPath } from '../../lib/asset-url';

/**
 * Read-only iframe viewer for pdf/html tabs. PDF rides WebView2's built-in
 * Chromium viewer via the asset protocol (convertFileSrc). HTML is served
 * with a hierarchy-preserving asset URL (assetUrlForPath — relative images
 * and css resolve) inside a fully sandboxed iframe: no scripts, no
 * same-origin, opaque origin — arbitrary files from disk never execute.
 */
export function ViewerPane({ tab }: { tab: EditorTab }) {
  const src = tab.viewerKind === 'pdf' ? convertFileSrc(tab.path) : assetUrlForPath(tab.path);

  return (
    <div className="h-full flex flex-col bg-[var(--color-bg-editor)]">
      <div className="shrink-0 flex items-center gap-2 px-3 py-1 border-b border-[var(--color-border)] text-[10px] text-[var(--color-text-muted)]">
        <span className="uppercase font-semibold tracking-wider">{tab.viewerKind}</span>
        <span className="truncate" title={tab.path}>{tab.title}</span>
        <div className="flex-1" />
        <button
          onClick={() => {
            invoke('open_path_default', { path: tab.path }).catch((err) =>
              console.error('Open externally failed:', err),
            );
          }}
          title="Open in system default app"
          className="flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-secondary)] cursor-pointer transition-colors"
        >
          <ExternalLink size={11} />
          Open externally
        </button>
      </div>
      {tab.viewerKind === 'pdf' ? (
        <iframe src={src} title={tab.title} className="flex-1 w-full border-0" />
      ) : (
        <iframe src={src} title={tab.title} sandbox="" className="flex-1 w-full border-0 bg-white" />
      )}
    </div>
  );
}
