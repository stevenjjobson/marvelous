import { useEffect, lazy, Suspense } from 'react';
import { openSearchPanel } from '@codemirror/search';
import { FolderOpen, FolderTree, HardDrive } from 'lucide-react';
import { EditorPane } from './components/editor/EditorPane';
import { EditorTabs } from './components/editor/EditorTabs';
import { FileTree } from './components/sidebar/FileTree';
import { ExplorerTree } from './components/sidebar/ExplorerTree';
import { AppDialog } from './components/shared/AppDialog';
import { CommandPalette } from './components/shared/CommandPalette';
import { LinkUpdateReview } from './components/shared/LinkUpdateReview';
import { CloseGuard } from './components/shell/CloseGuard';
import { Header } from './components/shell/Header';
import { StatusBar } from './components/shell/StatusBar';
import { Titlebar } from './components/shell/Titlebar';
import { useAppStore } from './stores/appStore';
import { useEditorStore } from './stores/editorStore';
import { useWorkspaceStore } from './stores/workspaceStore';
import { chooseFolder } from './lib/config';
import { getActiveEditorView } from './components/editor/editorViewRef';

// Lazy AND mounted only while a diagram is open: the overlay reaches the mermaid
// renderer, and anything statically reachable from App would pull that ~550KB
// module into the startup chunk.
const DiagramOverlay = lazy(() =>
  import('./components/editor/DiagramOverlay').then((m) => ({ default: m.DiagramOverlay })),
);

// Side-by-side badge toggle at the top of the sidebar: the workspace's own
// markdown tree vs a lazy Windows-style Explorer rooted at the user folder.
function SidebarModeToggle() {
  const mode = useWorkspaceStore((s) => s.sidebarMode);
  const setMode = useWorkspaceStore((s) => s.setSidebarMode);
  const workspace = useWorkspaceStore((s) => s.workspace);

  const badge = (
    active: boolean,
    onClick: () => void,
    icon: React.ReactNode,
    label: string,
    title: string,
  ) => (
    <button
      onClick={onClick}
      title={title}
      className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1 text-[10px] rounded-[var(--radius-sm)] cursor-pointer transition-colors
        ${active
          // Flat: no fill, no container. The active mode is the one wearing the
          // accent, which is all the distinction two options need — a filled
          // pill made a panel switch look like the loudest control in the app.
          ? 'text-[var(--color-accent)] font-medium'
          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)]'
        }`}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div className="flex items-center gap-1 p-1.5 border-b border-[var(--color-border)] shrink-0">
      {badge(
        mode === 'workspace',
        () => setMode('workspace'),
        <FolderTree size={11} />,
        workspace ? workspace.name : 'Workspace',
        'Workspace markdown tree',
      )}
      {badge(
        mode === 'explorer',
        () => setMode('explorer'),
        <HardDrive size={11} />,
        'Explorer',
        'Browse from your user folder — right-click a folder to open it as the workspace',
      )}
    </div>
  );
}

function SidebarBody() {
  const mode = useWorkspaceStore((s) => s.sidebarMode);
  return mode === 'explorer' ? <ExplorerTree /> : <FileTree />;
}

function EmptyState() {
  const openWorkspaceAndRemember = useWorkspaceStore((s) => s.openWorkspaceAndRemember);
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 text-[var(--color-text-muted)]">
      <FolderOpen size={40} strokeWidth={1.2} />
      <p className="text-[13px]">Open a folder to start reading markdown.</p>
      <button
        onClick={() => {
          void chooseFolder().then((chosen) => {
            if (chosen) void openWorkspaceAndRemember(chosen);
          });
        }}
        className="px-3 py-1.5 text-[12px] rounded-[var(--radius-md)] bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] cursor-pointer transition-colors"
      >
        Open Folder
      </button>
      <p className="text-[10px] max-w-[360px] text-center leading-relaxed">
        If the folder is a git repository, Marvelous keeps version history:
        every save is committed, and you can compare or revert past versions.
      </p>
    </div>
  );
}

export default function App() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const tabs = useEditorStore((s) => s.tabs);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const headerCollapsed = useAppStore((s) => s.headerCollapsed);
  const expandedDiagram = useAppStore((s) => s.expandedDiagram);

  // Ctrl+S opens the save panel (visible-impact save); Ctrl+S again while
  // it is open confirms instantly. Ctrl+Shift+S = save-as. Ctrl+F opens
  // in-document search from anywhere the editor's own keymap can't reach.
  // App-wide.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+K: find a file by name. Unclaimed on this platform — CodeMirror's
      // standardKeymap remaps its emacs bindings (Ctrl-k = deleteToLineEnd) to
      // `mac:` only, and the app itself binds nothing but Ctrl+S / Ctrl+F /
      // Ctrl+L. preventDefault regardless: WebView2 treats it as a browser
      // shortcut. Deliberately NOT skipped inside text fields the way Ctrl+F
      // is — Ctrl+F has native find-in-field behaviour worth preserving and
      // Ctrl+K has none, so the toggle stays reachable from its own input.
      if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (e.repeat) return;
        // Nothing to search without a workspace, and the palette would open
        // onto an empty corpus with no way to fix it from there.
        if (!useWorkspaceStore.getState().workspace) return;
        const s = useAppStore.getState();
        s.setPaletteOpen(!s.paletteOpen);
        return;
      }
      if (e.ctrlKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        // Key auto-repeat from a held Ctrl+S must not open-then-confirm
        // before the user has seen anything.
        if (e.repeat) return;
        if (e.shiftKey) {
          window.dispatchEvent(new Event('marvelous:save-as'));
          return;
        }
        const s = useEditorStore.getState();
        if (s.savePanelOpen) {
          window.dispatchEvent(new Event('marvelous:save-confirm'));
          return;
        }
        const tab = s.tabs.find((t) => t.path === s.activeTabPath);
        if (tab?.dirty && !tab.viewerKind) s.setSavePanelOpen(true);
        return;
      }
      // Ctrl+F: CM's own searchKeymap handles it when the editor is focused
      // (arrives here defaultPrevented). This branch covers the rest —
      // preview mode (no CM mounted: steer to live, then open) and focus
      // elsewhere (sidebar etc.: open on the active view directly).
      if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'f' || e.key === 'F')) {
        if (e.defaultPrevented) return;
        // Native find-in-field behavior stays native in text inputs.
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        const s = useEditorStore.getState();
        const tab = s.tabs.find((tb) => tb.path === s.activeTabPath);
        // Compare mode: the diff panes carry their own search when focused.
        if (s.compareState !== null || !tab || tab.viewerKind) return;
        e.preventDefault();
        if (s.editorMode === 'preview') {
          // Preview renders no editor — steer to live (session-only), then
          // wait out the async CM mount (capped so a failed mount can't
          // leave an immortal rAF loop).
          s.setEditorMode('live');
          let tries = 0;
          const attach = () => {
            const v = getActiveEditorView();
            if (v?.dom.isConnected) {
              try { openSearchPanel(v); } catch { /* fail-soft */ }
              return;
            }
            if (++tries < 60) requestAnimationFrame(attach);
          };
          requestAnimationFrame(attach);
          return;
        }
        const v = getActiveEditorView();
        if (v) {
          try { openSearchPanel(v); } catch { /* fail-soft */ }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="h-full flex flex-col">
      <Titlebar />
      {!headerCollapsed && <Header />}
      <div className="flex-1 flex overflow-hidden">
        {workspace ? (
          <>
            {/* Outlined, not washed: the accent rings the whole pane as an
                inset rounded card, so the tint stays a thin signal rather than
                a full surface while still matching the status bar's sidebar
                tab. overflow-hidden is load-bearing — the mode toggle's bottom
                rule and the tree's scroll area would otherwise square off the
                corners they run into. */}
            {!sidebarCollapsed && (
              <aside className="w-[230px] shrink-0 m-1.5 flex flex-col overflow-hidden bg-[var(--color-bg-secondary)] border border-[var(--color-accent)] rounded-[var(--radius-md)]">
                <SidebarModeToggle />
                <SidebarBody />
              </aside>
            )}
            <main className="flex-1 flex flex-col overflow-hidden">
              <EditorTabs />
              <div className="flex-1 overflow-hidden">
                {tabs.length > 0 ? (
                  <EditorPane />
                ) : (
                  <div className="h-full flex items-center justify-center text-[11px] text-[var(--color-text-muted)]">
                    Select a file from the sidebar.
                  </div>
                )}
              </div>
            </main>
          </>
        ) : (
          <EmptyState />
        )}
      </div>
      <StatusBar />
      <CloseGuard />
      <AppDialog />
      <CommandPalette />
      <LinkUpdateReview />
      {expandedDiagram && (
        <Suspense fallback={null}>
          <DiagramOverlay code={expandedDiagram.code} mermaidTheme={expandedDiagram.mermaidTheme} />
        </Suspense>
      )}
    </div>
  );
}
