import { useState, useRef, useCallback, useEffect } from 'react';
import { editorLanguageForPath, useEditorStore } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownPreview } from './MarkdownPreview';
import { DiffPane } from './DiffPane';
import { ViewerPane } from './ViewerPane';
import { EditorToolbar } from './EditorToolbar';
import { Copy, ExternalLink, MousePointer, Check, RefreshCw, Lock, Unlock, Columns2, Scissors, ClipboardPaste, Search, Save } from 'lucide-react';
import { OutlineBar } from './OutlineBar';
import { getActiveEditorView } from './editorViewRef';
import { invoke } from '@tauri-apps/api/core';
import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import { UniversalContextMenu, type ContextMenuItem } from '../shared/UniversalContextMenu';
import { openSearchPanel } from '@codemirror/search';
import { cleanOnPaste } from '../../lib/content-filters';
import { appParts, saveActiveDocument } from '../../lib/app-parts';
import { usePreviewFind } from '../../hooks/usePreviewFind';


export function EditorPane() {
  const tabs = useEditorStore((s) => s.tabs);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);
  const editorMode = useEditorStore((s) => s.editorMode);
  // Side-panel visibility flags are read here for the EditorSidePanel
  // render guard. The toolbar reads its own copies for button state.
  const wikilinksOpen = useEditorStore((s) => s.wikilinksOpen);
  const historyOpen = useEditorStore((s) => s.historyOpen);
  const outlineOpen = useEditorStore((s) => s.outlineOpen);
  const compareState = useEditorStore((s) => s.compareState);
  const clearCompare = useEditorStore((s) => s.clearCompare);
  const activeTab = tabs.find((t) => t.path === activeTabPath);
  const sidePanelVisible = wikilinksOpen || historyOpen;
  const isDiffMode = compareState !== null;

  // Save execution lives in SavePanel (visible-impact save flow). This
  // local error slot covers the flows that DON'T go through the panel:
  // Save As and reload-from-disk failures.
  const [saveError, setSaveError] = useState<string | null>(null);
  const savePanelOpen = useEditorStore((s) => s.savePanelOpen);
  const { SavePanel, SidePanel } = appParts();

  // Save As — writes a copy to a user-chosen path that may be outside the
  // workspace. Tab content was already cleaned on load (lib/content-filters).
  const [savedAsPath, setSavedAsPath] = useState<string | null>(null);
  const handleSaveAs = async () => {
    // Viewer tabs carry content: '' — the window-event path (Ctrl+Shift+S)
    // bypasses the render branch below and would write an empty file.
    if (!activeTab || activeTab.viewerKind) return;
    setSaveError(null);
    let chosen: string | null;
    try {
      chosen = await saveDialog({
        title: 'Save As',
        defaultPath: activeTab.title,
        filters: [
          { name: 'Markdown', extensions: ['md'] },
          { name: 'All files', extensions: ['*'] },
        ],
      });
    } catch (err) {
      setSaveError(String(err));
      return;
    }
    if (!chosen) return;
    try {
      await invoke('save_file_external', {
        path: chosen,
        content: activeTab.content,
      });
      setSavedAsPath(chosen);
      window.setTimeout(() => setSavedAsPath((p) => (p === chosen ? null : p)), 3000);
    } catch (err) {
      setSaveError(`Save As failed: ${err}`);
    }
  };

  // Clear diff view when tab changes or closes
  useEffect(() => {
    if (compareState && activeTabPath !== compareState.path) {
      clearCompare();
    }
  }, [activeTabPath, compareState, clearCompare]);

  // Wire Ctrl+Shift+S → handleSaveAs. Defined later in this component;
  // we attach the listener on every render so it always sees the
  // freshest activeTab via closure. The event is fired from the App-level
  // keyboard handler so the dialog + toast UX is consistent between
  // keyboard and toolbar.
  useEffect(() => {
    const onSaveAs = () => { void handleSaveAs(); };
    window.addEventListener('marvelous:save-as', onSaveAs);
    return () => window.removeEventListener('marvelous:save-as', onSaveAs);
  });

  // With no document open the start screen stands here instead (App).
  if (!activeTab) return null;

  // Viewer tabs (pdf/html) render an iframe pane and nothing else — this
  // early return structurally suppresses the externally-modified banner,
  // outline bar, editor toolbar, save-as toast, and side panel.
  if (activeTab.viewerKind) {
    return <ViewerPane tab={activeTab} />;
  }

  const isReadOnly = false;

  // Externally-modified banner — shown when another tool rewrites the
  // on-disk file under an open tab. Without this banner, the user
  // silently overwrites those changes on next save. Two reload modes
  // via reloadTab and markExternallyResolved respectively.
  const handleReloadFromDisk = async () => {
    if (!activeTab) return;
    try {
      // reloadTab cleans it on load, as openFile does.
      const content = await invoke<string>('read_file', { path: activeTab.path });
      useEditorStore.getState().reloadTab(activeTab.path, content);
      // Resolving the banner ends the reason the disk compare was open, so
      // close it and drop back to whatever view was active before Review.
      // (editorMode is never touched by compare, so clearing restores it.)
      if (compareState?.fromHash === 'disk') clearCompare();
    } catch (err) {
      setSaveError(`Reload failed: ${err}`);
    }
  };

  // Third path off the banner: review the external change block by block
  // instead of taking all of it (Reload) or none of it (Keep mine). Reuses
  // the non-commit compare shape SavePanel already opens, so the transfer
  // bar's ← chevron pulls individual blocks of the other tool's write into
  // the buffer. Re-reads at click time so a still-running writer can't leave
  // a stale version on screen.
  const handleReviewChange = async () => {
    if (!activeTab) return;
    try {
      const diskContent = await invoke<string>('read_file', { path: activeTab.path });
      useEditorStore.getState().setCompareState({
        path: activeTab.path,
        fromHash: 'disk',
        toHash: 'unsaved',
        fromLabel: 'On disk now',
        toLabel: 'Your version',
        fromContent: diskContent,
        toContent: '', // substituted with the live buffer at the DiffPane call
      });
    } catch (err) {
      setSaveError(`Compare failed: ${err}`);
    }
  };

  return (
    <div className="h-full bg-[var(--color-bg-editor)] flex flex-col">
      {activeTab.externallyModified && (
        <div className={`px-3 py-1.5 border-b text-[10px] flex items-center gap-2
          ${activeTab.dirty
            ? 'bg-[var(--color-error)]/10 border-[var(--color-error)]/40 text-[var(--color-error)]'
            : 'bg-[var(--color-warning)]/10 border-[var(--color-warning)]/40 text-[var(--color-warning)]'
          }`}>
          <RefreshCw size={11} className="shrink-0" />
          <span className="flex-1">
            <span className="font-medium">File changed on disk</span>
            {/* Size of what the OTHER tool did (baseline vs disk) — never the
                buffer delta, which would fold in the user's own typing. */}
            {activeTab.externalStat && (
              <span className="ml-2 font-mono not-italic">
                +{activeTab.externalStat.added} −{activeTab.externalStat.removed}
              </span>
            )}
            {(activeTab.externalWrites ?? 0) > 1 && (
              <span className="ml-1.5 text-[var(--color-text-muted)] not-italic">
                · {activeTab.externalWrites} writes
              </span>
            )}
            <span className="ml-2 text-[var(--color-text-muted)] not-italic">
              {activeTab.dirty
                ? 'You have unsaved changes — Reload will discard your edits.'
                : 'Another tool wrote new content.'}
            </span>
          </span>
          <button
            onClick={() => { void handleReviewChange(); }}
            className="px-2 py-0.5 text-[10px] rounded-[var(--radius-sm)] bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-active)] cursor-pointer transition-colors flex items-center gap-1"
            title="Compare against the on-disk version — pull back individual blocks"
          >
            <Columns2 size={10} /> Review
          </button>
          <button
            onClick={() => { void handleReloadFromDisk(); }}
            className="px-2 py-0.5 text-[10px] rounded-[var(--radius-sm)] bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-active)] cursor-pointer transition-colors"
            title="Replace tab content with the on-disk version"
          >
            Reload
          </button>
          <button
            onClick={() => {
              useEditorStore.getState().markExternallyResolved(activeTab.path);
              // Symmetric with Reload: either resolution ends the compare.
              if (compareState?.fromHash === 'disk') clearCompare();
            }}
            className="px-2 py-0.5 text-[10px] rounded-[var(--radius-sm)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors"
            title="Dismiss this banner — the next Save will overwrite the on-disk version"
          >
            Keep mine
          </button>
        </div>
      )}

      {/* Editor + internal sidebar */}
      <div className="flex-1 overflow-hidden flex">
        {/* Left outline bar — navigation within the file (sibling of the editor
            column, outside ResizablePanels so mode switches don't remount it). */}
        {outlineOpen && <OutlineBar content={activeTab.content} />}
        {/* Editor column */}
        <div className="flex-1 overflow-hidden flex flex-col">
          <div className="flex-1 overflow-hidden relative flex">
          {/* Main content: DiffPane when comparing, ResizablePanels otherwise.
              toContent is ALWAYS substituted with the live buffer — compare
              only opens for the active tab (the effect above clears it on
              path mismatch), so the left "Current" pane must show what the
              tab actually holds. This is also what makes the transfer bar's
              apply loop coherent: hunk-apply writes the tab, the pane
              re-renders from it, hunks recompute against fresh content. */}
          {isDiffMode ? (
            <DiffPane compare={{ ...compareState, toContent: activeTab.content }} />
          ) : (
            <ResizablePanels
              editorMode={editorMode}
              isReadOnly={isReadOnly}
              content={activeTab.content}
            />
          )}

          {/* Floating toolbar — extracted to EditorToolbar.tsx so the
              ui-registry editor-toolbar entry resolves to a real
              consumed symbol (rule-12 spec↔code drift). */}
          <EditorToolbar
            isReadOnly={isReadOnly}
            dirty={!!activeTab.dirty}
            onSaveAs={() => { void handleSaveAs(); }}
          />

          {/* Save panel — visible-impact save flow (Ctrl+S / toolbar Save).
              Renders in diff mode too (save-in-diff, operator ruling
              2026-08-01): the left compare pane is editable, so saving must
              not require closing the comparison. */}
          {savePanelOpen && SavePanel && <SavePanel tab={activeTab} />}

          {/* Save As / reload error toast. */}
          {saveError && (
            <div className="absolute top-12 right-2 z-10 flex items-center gap-1.5 px-2.5 py-1.5 bg-[var(--color-bg-secondary)] border border-[var(--color-error)]/40 rounded-[var(--radius-md)] shadow-md text-[10px] text-[var(--color-error)] max-w-[400px]">
              <span className="truncate">{saveError}</span>
              <button
                onClick={() => setSaveError(null)}
                className="shrink-0 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          {/* Save As confirmation toast — auto-hides after 3s. */}
          {savedAsPath && (
            <div
              className="absolute top-12 right-2 z-10 flex items-center gap-1.5 px-2.5 py-1.5 bg-[var(--color-bg-secondary)] border border-[var(--color-success)]/40 rounded-[var(--radius-md)] shadow-md text-[10px] text-[var(--color-text-secondary)] max-w-[400px]"
              title={savedAsPath}
            >
              <Check size={11} className="shrink-0 text-[var(--color-success)]" />
              <span className="truncate">Saved to {savedAsPath}</span>
            </div>
          )}
          </div>

        </div>

        {/* Wikilinks + git history side panel — independent toggles, stack vertically */}
        {sidePanelVisible && activeTab && SidePanel && (
          <SidePanel filePath={activeTab.path} />
        )}
      </div>
    </div>
  );
}

// --- Resizable Editor/Preview/Chat Panels ---

interface ResizablePanelsProps {
  editorMode: 'edit' | 'live' | 'split' | 'preview';
  isReadOnly: boolean;
  content: string;
}

function ResizablePanels({ editorMode, isReadOnly, content }: ResizablePanelsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Store panel sizes as fractions (0-1). Null means recalculate from panel count.
  const [sizes, setSizes] = useState<number[] | null>(null);
  const [previewCtx, setPreviewCtx] = useState<{ x: number; y: number } | null>(null);
  // The editor panes are contenteditable, so before this they fell through to
  // the WebView's own menu — Reload and Inspect beside Copy.
  const [editorCtx, setEditorCtx] = useState<{ x: number; y: number } | null>(null);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);

  // Split-mode scroll lock — when on, scrolling either pane proportionally
  // scrolls the other. Editor scroller = the live CM view's scrollDOM (via the
  // shared ref); preview scroller = the overflow-auto wrapper below. A re-entry
  // guard stops the A→B→A feedback loop. Phase 14.3 Track 5b.
  const previewScrollerRef = useRef<HTMLDivElement | null>(null);
  usePreviewFind(previewScrollerRef);
  const [scrollLock, setScrollLock] = useState(false);
  const syncingRef = useRef(false);
  const webPictures = useAppStore((s) => s.webPictures); // a change makes the editor anew

  useEffect(() => {
    if (!scrollLock || editorMode !== 'split') return;
    const preview = previewScrollerRef.current;
    if (!preview) return;

    let editorScroller: HTMLElement | null = null;
    let raf = 0;
    const syncFromTo = (from: HTMLElement, to: HTMLElement) => {
      const fromMax = from.scrollHeight - from.clientHeight;
      const toMax = to.scrollHeight - to.clientHeight;
      if (fromMax <= 0) return;
      to.scrollTop = (from.scrollTop / fromMax) * toMax;
    };
    const onEditorScroll = () => {
      if (syncingRef.current || !editorScroller) return;
      syncingRef.current = true;
      syncFromTo(editorScroller, preview);
      requestAnimationFrame(() => { syncingRef.current = false; });
    };
    const onPreviewScroll = () => {
      if (syncingRef.current || !editorScroller) return;
      syncingRef.current = true;
      syncFromTo(preview, editorScroller);
      requestAnimationFrame(() => { syncingRef.current = false; });
    };
    const attach = () => {
      editorScroller = getActiveEditorView()?.scrollDOM ?? null;
      if (!editorScroller) { raf = requestAnimationFrame(attach); return; } // CM mounts async
      editorScroller.addEventListener('scroll', onEditorScroll, { passive: true });
      preview.addEventListener('scroll', onPreviewScroll, { passive: true });
    };
    attach();

    return () => {
      cancelAnimationFrame(raf);
      editorScroller?.removeEventListener('scroll', onEditorScroll);
      preview.removeEventListener('scroll', onPreviewScroll);
    };
  }, [scrollLock, editorMode, activeTabPath, webPictures]);

  // Determine which panels are visible (fixed order: edit/live, preview, chat).
  // Live mode mounts the editor with the live-preview plugin under a DISTINCT
  // panel id so panelKey changes and React remounts with the new extension set
  // (Track 5d — without the distinct id the plugin would never toggle on).
  const panels: { id: string; render: () => React.ReactNode }[] = [];
  if (editorMode === 'live') {
    panels.push({ id: 'live', render: () => <div className="h-full overflow-auto" onContextMenu={onEditorContext}><MarkdownEditor readOnly={isReadOnly} livePreview /></div> });
  } else if (editorMode === 'edit' || editorMode === 'split') {
    panels.push({ id: 'edit', render: () => <div className="h-full overflow-auto" onContextMenu={onEditorContext}><MarkdownEditor readOnly={isReadOnly} /></div> });
  }
  if (editorMode === 'split' || editorMode === 'preview') {
    panels.push({ id: 'preview', render: () => (
      <div
        ref={previewScrollerRef}
        className="h-full overflow-auto"
        onContextMenu={(e) => { e.preventDefault(); setPreviewCtx({ x: e.clientX, y: e.clientY }); }}
      >
        <MarkdownPreview content={content} baseFile={activeTabPath ?? undefined} />
      </div>
    ) });
  }
  const onEditorContext = (e: React.MouseEvent) => {
    e.preventDefault();
    setEditorCtx({ x: e.clientX, y: e.clientY });
  };

  /** Clipboard and navigation against the live CodeMirror view. Everything
   *  reads the view at click time — the menu outlives the render that opened
   *  it, and a pane switch in between would strand a captured reference. */
  const editorMenuItems = (): ContextMenuItem[] => {
    const view = getActiveEditorView();
    const dirty = useEditorStore.getState().tabs.find((t) => t.path === activeTabPath)?.dirty ?? false;
    const sel = view ? view.state.selection.main : null;
    const hasSelection = !!sel && !sel.empty;
    const extra = appParts().editorMenuItems?.(activeTabPath) ?? [];
    const selectedText = view && sel && !sel.empty ? view.state.sliceDoc(sel.from, sel.to) : '';
    return [
      {
        label: 'Cut', icon: Scissors, disabled: !hasSelection || isReadOnly,
        action: () => {
          if (!view || !sel) return;
          void navigator.clipboard.writeText(selectedText);
          view.dispatch({ changes: { from: sel.from, to: sel.to, insert: '' } });
          view.focus();
        },
      },
      {
        label: 'Copy', icon: Copy, disabled: !hasSelection,
        action: () => { if (selectedText) void navigator.clipboard.writeText(selectedText); },
      },
      {
        label: 'Paste', icon: ClipboardPaste, disabled: isReadOnly,
        action: () => {
          if (!view) return;
          void navigator.clipboard.readText().then((text) => {
            if (!text) return;
            const cur = view.state.selection.main;
            const insert = activeTabPath && editorLanguageForPath(activeTabPath) === 'markdown' ? cleanOnPaste(text) : text;
            view.dispatch({ changes: { from: cur.from, to: cur.to, insert } });
            view.focus();
          });
        },
      },
      {
        label: 'Select all', icon: MousePointer,
        action: () => {
          if (!view) return;
          view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
          view.focus();
        },
      },
      ...(extra.length ? [{ label: '', action: () => {}, divider: true }, ...extra] : []),
      { label: '', action: () => {}, divider: true },
      {
        label: 'Find in document', icon: Search,
        action: () => { if (view) { try { openSearchPanel(view); } catch { /* fail-soft */ } } },
      },
      { label: '', action: () => {}, divider: true },
      {
        // Read at click time rather than subscribed: this component does not
        // track the tab, and the menu is built the moment it opens.
        label: 'Save', icon: Save, disabled: !dirty || isReadOnly,
        action: saveActiveDocument,
      },
      {
        label: 'Show in system explorer', icon: ExternalLink,
        action: () => { if (activeTabPath) void invoke('reveal_in_explorer', { path: activeTabPath }); },
      },
    ];
  };

  // Default to even split when panel count changes
  const panelCount = panels.length;
  const effectiveSizes = (sizes && sizes.length === panelCount) ? sizes : panels.map(() => 1 / panelCount);

  const handleDrag = useCallback((dividerIndex: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const containerWidth = container.offsetWidth;
    const startX = e.clientX;
    const startSizes = [...effectiveSizes];

    const onMove = (ev: PointerEvent) => {
      const delta = (ev.clientX - startX) / containerWidth;
      const newSizes = [...startSizes];
      const minFraction = 80 / containerWidth; // 80px min

      newSizes[dividerIndex] = Math.max(minFraction, startSizes[dividerIndex] + delta);
      newSizes[dividerIndex + 1] = Math.max(minFraction, startSizes[dividerIndex + 1] - delta);

      // Normalize
      const total = newSizes.reduce((a, b) => a + b, 0);
      setSizes(newSizes.map(s => s / total));
    };

    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  }, [effectiveSizes]);

  // Reset sizes when panel configuration changes
  const panelKey = panels.map(p => p.id).join('-');

  if (panels.length === 0) {
    return <div className="flex-1" />;
  }

  return (
    <div ref={containerRef} key={panelKey} className="relative group flex-1 h-full overflow-hidden flex">
      {/* Split-mode scroll-lock toggle — hover-revealed (stays lit when on). */}
      {panels.length > 1 && (
        <button
          onClick={() => setScrollLock((v) => !v)}
          title={scrollLock
            ? 'Scroll lock on — editor & preview scroll together'
            : 'Scroll lock off — click to sync scrolling'}
          className={`absolute top-2 left-1/2 -translate-x-1/2 z-10 flex items-center justify-center w-6 h-6 rounded-full border backdrop-blur-sm cursor-pointer transition-opacity ${
            scrollLock
              ? 'opacity-100 bg-[var(--color-accent-muted)] border-[var(--color-accent)]/40 text-[var(--color-accent)]'
              : 'opacity-0 group-hover:opacity-100 bg-[var(--color-bg-secondary)]/90 border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
          }`}
        >
          {scrollLock ? <Lock size={12} /> : <Unlock size={12} />}
        </button>
      )}
      {panels.map((panel, i) => (
        <div key={panel.id} className="flex h-full" style={{ width: `${effectiveSizes[i] * 100}%` }}>
          <div className={`flex-1 min-w-0 h-full ${panel.id === 'chat' ? 'overflow-auto' : 'overflow-hidden'}`}>
            {panel.render()}
          </div>
          {i < panels.length - 1 && (
            <div
              onPointerDown={handleDrag(i)}
              className="w-1 h-full shrink-0 cursor-col-resize bg-[var(--color-border)] hover:bg-[var(--color-accent)] transition-colors"
            />
          )}
        </div>
      ))}

      {/* Preview right-click context menu */}
      {editorCtx && (
        <UniversalContextMenu x={editorCtx.x} y={editorCtx.y} onClose={() => setEditorCtx(null)} items={editorMenuItems()} />
      )}
      {previewCtx && (
        <UniversalContextMenu x={previewCtx.x} y={previewCtx.y} onClose={() => setPreviewCtx(null)}
          items={[
            { label: 'Copy', icon: Copy, action: () => {
              const sel = window.getSelection()?.toString();
              if (sel) navigator.clipboard.writeText(sel);
            }},
            { label: 'Select All', icon: MousePointer, action: () => {
              const previewEl = containerRef.current?.querySelector('.prose-custom');
              if (previewEl) {
                const range = document.createRange();
                range.selectNodeContents(previewEl);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
              }
            }},
            { label: '', action: () => {}, divider: true },
            { label: 'Open Target Folder', icon: ExternalLink, action: () => {
              if (activeTabPath) invoke('reveal_in_explorer', { path: activeTabPath });
            }},
          ]}
        />
      )}
    </div>
  );
}
