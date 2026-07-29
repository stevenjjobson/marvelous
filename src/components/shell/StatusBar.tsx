import { useMemo } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { editorLanguageForPath, useEditorStore } from '../../stores/editorStore';
import { codeLanguageDescriptionForPath } from '../editor/MarkdownEditor';

/** Human label for the status bar: language-data name for code files
 *  (e.g. "Rust", "Python"), the editor language otherwise. */
function languageLabel(path: string): string {
  const language = editorLanguageForPath(path);
  if (language !== 'code') return language;
  return codeLanguageDescriptionForPath(path)?.name ?? 'code';
}
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { persistConfigPatch } from '../../lib/config';
import { THEMES } from '../../lib/themes';
import type { ThemeName } from '../../lib/types';

export function StatusBar() {
  const tabs = useEditorStore((s) => s.tabs);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);

  const active = tabs.find((t) => t.path === activeTabPath) ?? null;
  // Newline count without allocating a per-line array (runs per keystroke).
  const lineCount = useMemo(() => {
    if (!active) return 0;
    let n = 1;
    for (let i = active.content.indexOf('\n'); i !== -1; i = active.content.indexOf('\n', i + 1)) n++;
    return n;
  }, [active?.content]);
  const label = useMemo(
    () => (active && !active.viewerKind ? languageLabel(active.path) : null),
    [active?.path, active?.viewerKind],
  );

  return (
    <div className="h-6 shrink-0 flex items-center gap-3 px-2 text-[10px] text-[var(--color-text-muted)] bg-[var(--color-bg-secondary)] border-t border-[var(--color-border)]">
      {workspace && (
        <button
          onClick={toggleSidebar}
          title={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          className="p-0.5 rounded-[var(--radius-sm)] shrink-0 hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
        >
          {sidebarCollapsed ? <PanelLeftOpen size={12} /> : <PanelLeftClose size={12} />}
        </button>
      )}
      {active ? (
        <>
          <span className="truncate" title={active.path}>
            {active.title}
            {active.dirty && <span className="text-[var(--color-warning)]"> •</span>}
          </span>
          {active.viewerKind ? (
            <span className="shrink-0 uppercase">{active.viewerKind}</span>
          ) : (
            <>
              <span className="shrink-0">{label}</span>
              <span className="shrink-0">{lineCount} lines</span>
            </>
          )}
        </>
      ) : (
        <span className="truncate">{workspace ? workspace.name : 'No file open'}</span>
      )}
      <div className="flex-1" />
      <select
        value={theme}
        onChange={(e) => {
          const t = e.target.value as ThemeName;
          setTheme(t);
          void persistConfigPatch({ theme: t });
        }}
        title="Theme"
        className="shrink-0 text-[10px] bg-transparent text-[var(--color-text-muted)] border-none outline-none cursor-pointer hover:text-[var(--color-text-secondary)]"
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
