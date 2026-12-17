import { lazy, Suspense, useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { EditorPane } from '../components/editor/EditorPane';
import { AppDialog } from '../components/shared/AppDialog';
import { Titlebar } from '../components/shell/Titlebar';
import { useAppStore } from '../stores/appStore';
import { useEditorStore } from '../stores/editorStore';
import { useDocumentKeys } from '../hooks/useDocumentKeys';
import { openFileByPath } from '../lib/open-file';
import { basename } from '../lib/path';
import { chooseDocument } from './choose-document';
import { ViewerStart } from './ViewerStart';
import { ViewerStatusBar } from './ViewerStatusBar';

// Mounted only while a diagram is open, and loaded then: it reaches the
// mermaid renderer, which would otherwise join the startup chunk.
const DiagramOverlay = lazy(() =>
  import('../components/editor/DiagramOverlay').then((m) => ({ default: m.DiagramOverlay })),
);

/** The viewer's window: one document, filling it. */
export function ViewerApp() {
  const tab = useEditorStore((s) => s.tabs.find((t) => t.path === s.activeTabPath) ?? null);
  const expandedDiagram = useAppStore((s) => s.expandedDiagram);
  const name = tab ? basename(tab.path) : null;
  const title = name ? `${name}${tab?.dirty ? ' •' : ''}` : undefined;

  useDocumentKeys();

  // Ctrl+O opens a document.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        if (!e.repeat) void chooseDocument();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A file dropped anywhere in the window opens.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === 'drop' && e.payload.paths[0]) void openFileByPath(e.payload.paths[0]);
      })
      .then((fn) => { if (alive) unlisten = fn; else fn(); });
    return () => { alive = false; unlisten?.(); };
  }, []);

  // The taskbar names the document, so several viewer windows can be told apart.
  useEffect(() => {
    void getCurrentWindow().setTitle(name ? `${name} — Marvelous` : 'Marvelous');
  }, [name]);

  return (
    <div className="h-full flex flex-col">
      <Titlebar document={title} />
      <main className="relative flex-1 min-w-0 overflow-hidden">
        {tab ? <EditorPane /> : <ViewerStart />}
      </main>
      <ViewerStatusBar />
      <AppDialog />
      {expandedDiagram && (
        <Suspense fallback={null}>
          <DiagramOverlay code={expandedDiagram.code} mermaidTheme={expandedDiagram.mermaidTheme} />
        </Suspense>
      )}
    </div>
  );
}
