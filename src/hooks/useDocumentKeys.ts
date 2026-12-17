import { useEffect } from 'react';
import { openSearchPanel } from '@codemirror/search';
import { useEditorStore } from '../stores/editorStore';
import { getActiveEditorView } from '../components/editor/editorViewRef';
import { saveActiveDocument } from '../lib/app-parts';

/** The document keys, app-wide: Ctrl+S saves (or, with a save panel open,
 *  confirms it), Ctrl+Shift+S is Save As, and Ctrl+F opens in-document search
 *  from anywhere the editor's own keymap can't reach. Mount once, in the app's
 *  root component. */
export function useDocumentKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
        saveActiveDocument();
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
}
