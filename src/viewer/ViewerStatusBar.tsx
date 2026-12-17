import { useMemo } from 'react';
import { useAppStore } from '../stores/appStore';
import { editorLanguageForPath, useEditorStore } from '../stores/editorStore';
import { codeLanguageDescriptionForPath } from '../components/editor/MarkdownEditor';
import { zoomReset, zoomStep } from '../lib/zoom';
import { persistConfigPatch } from '../lib/config';
import { THEMES } from '../lib/themes';
import type { ThemeName } from '../lib/types';

function languageLabel(path: string): string {
  const language = editorLanguageForPath(path);
  if (language !== 'code') return language;
  return codeLanguageDescriptionForPath(path)?.name ?? 'code';
}

const btn = 'h-full px-1 flex items-center shrink-0 cursor-pointer transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]';

/** The viewer's bottom row: what the document is and where the caret is,
 *  whether it is saved, its zoom, and the theme. */
export function ViewerStatusBar() {
  const active = useEditorStore((s) => s.tabs.find((t) => t.path === s.activeTabPath) ?? null);
  const cursor = useEditorStore((s) => s.cursor);
  const editorMode = useEditorStore((s) => s.editorMode);
  const comparing = useEditorStore((s) => s.compareState !== null);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const editorScale = useAppStore((s) => s.editorScale);
  const previewScale = useAppStore((s) => s.previewScale);

  const lineCount = useMemo(() => {
    if (!active) return 0;
    let n = 1;
    for (let i = active.content.indexOf('\n'); i !== -1; i = active.content.indexOf('\n', i + 1)) n++;
    return n;
  }, [active?.content]);

  const region = editorMode === 'preview' && !comparing ? 'preview' : 'editor';
  const scale = region === 'preview' ? previewScale : editorScale;

  return (
    <div className="h-6 shrink-0 flex items-center gap-3 px-2 text-[10px] text-[var(--color-text-secondary)] bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
      <div className="flex-1 min-w-0 flex items-center gap-3 overflow-hidden whitespace-nowrap">
        {active && (active.viewerKind ? (
          <span className="shrink-0 uppercase">{active.viewerKind}</span>
        ) : (
          <>
            <span className="shrink-0">{languageLabel(active.path)}</span>
            {/* Preview renders no editor, so a caret in the store belongs to
                the last edit, not to this view. */}
            {cursor && editorMode !== 'preview' && (
              <span className="shrink-0 tabular-nums" title="Caret position — line and column">
                {'Ln ' + cursor.line + ', Col ' + cursor.col}
                {cursor.selected > 0 && ' (' + cursor.selected.toLocaleString() + ' selected)'}
              </span>
            )}
            <span className="shrink-0">{lineCount.toLocaleString()} lines</span>
            <span className={`shrink-0 ${active.dirty ? 'text-[var(--color-warning)]' : ''}`}>
              {active.dirty ? 'Unsaved changes' : 'Saved'}
            </span>
          </>
        ))}
      </div>
      {active && !active.viewerKind && (
        <div
          className="h-full flex items-center shrink-0"
          title={`${region === 'preview' ? 'Preview' : 'Editor'} zoom — Ctrl+wheel, or Ctrl+= / Ctrl+− / Ctrl+0`}
        >
          <button className={btn} onClick={() => zoomStep(region, -1)} aria-label="Zoom out">−</button>
          <button className={`${btn} tabular-nums`} onClick={() => zoomReset(region)} aria-label="Reset zoom to 100%">
            {Math.round(scale * 100)}%
          </button>
          <button className={btn} onClick={() => zoomStep(region, 1)} aria-label="Zoom in">+</button>
        </div>
      )}
      <select
        value={theme}
        onChange={(e) => {
          const t = e.target.value as ThemeName;
          setTheme(t);
          void persistConfigPatch({ theme: t });
        }}
        title="Theme"
        className="min-w-0 text-[10px] bg-transparent text-[var(--color-text-secondary)] border-none outline-none cursor-pointer hover:text-[var(--color-text-primary)]"
      >
        {THEMES.map((t) => (
          <option key={t} value={t} className="bg-[var(--color-bg-primary)] text-[var(--color-text-primary)]">
            {t}
          </option>
        ))}
      </select>
    </div>
  );
}
