import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { ExternalLink } from 'lucide-react';
import type { EditorTab } from '../../lib/types';
import { assetUrlForPath } from '../../lib/asset-url';
import { keepPlace, placeOf } from '../../lib/object-embed';
import { ObjectView } from '../objects/ObjectView';

/**
 * Read-only viewer tabs. PDF rides WebView2's built-in
 * Chromium viewer via the asset protocol (convertFileSrc). HTML is served
 * with a hierarchy-preserving asset URL (assetUrlForPath — relative images
 * and css resolve) inside a fully sandboxed iframe: no scripts, no
 * same-origin, opaque origin — arbitrary files from disk never execute.
 * Every other kind is shown by its object type (lib/object-types).
 */
export function ViewerPane({ tab }: { tab: EditorTab }) {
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
        <iframe src={convertFileSrc(tab.path)} title={tab.title} className="flex-1 w-full border-0" />
      ) : tab.viewerKind === 'html' ? (
        <iframe src={assetUrlForPath(tab.path)} title={tab.title} sandbox="" className="flex-1 w-full border-0 bg-white" />
      ) : (
        <div className="object-tab flex-1 min-h-0 overflow-auto p-4">
          <ObjectView path={tab.path} state={placeOf(tab.path)} remember={(patch) => keepPlace(tab.path, patch)} />
        </div>
      )}
    </div>
  );
}
