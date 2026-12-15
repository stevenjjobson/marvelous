import { useEffect, type RefObject } from 'react';
import { useEditorStore } from '../stores/editorStore';
import { findInRendered, paintMatches } from '../lib/rendered-find';

/**
 * Highlights the current search in the rendered page.
 *
 * In Split the editor is beside it, so the editor keeps the match count and the
 * scroll position. In Preview the page is all there is: it reports its own
 * count, brings a match into view, and Escape ends the search as it would in
 * the editor's panel.
 */
export function usePreviewFind(scrollerRef: RefObject<HTMLElement | null>): void {
  const mode = useEditorStore((s) => s.editorMode);
  const path = useEditorStore((s) => s.activeTabPath);
  const find = useEditorStore((s) => s.liveFind);
  const pendingReveal = useEditorStore((s) => s.pendingReveal);

  // Opening a search result by file name keeps the view you are in, and in
  // Preview there is no editor to take the search it carries.
  useEffect(() => {
    if (mode !== 'preview' || !pendingReveal || pendingReveal.path !== path) return;
    const s = useEditorStore.getState();
    const query = pendingReveal.query ?? '';
    const content = s.tabs.find((t) => t.path === path)?.content ?? '';
    if (query && content.toLowerCase().includes(query.toLowerCase())) {
      s.setLiveFind({ search: query, caseSensitive: false, regexp: false, wholeWord: false, literal: true });
    }
    s.clearReveal();
  }, [mode, path, pendingReveal]);

  useEffect(() => {
    const root = scrollerRef.current;
    if (!root || !find || (mode !== 'preview' && mode !== 'split')) return;
    const alone = mode === 'preview';

    const run = () => {
      const { ranges, capped } = findInRendered(root, find);
      paintMatches(ranges);
      if (alone) useEditorStore.getState().setSearchMatches({ count: ranges.length, capped });
      return ranges;
    };
    const ranges = run();
    if (alone) scrollToMatch(root, ranges);

    // Diagrams and edits change the page after it is drawn. An edit in Split
    // does so on every keystroke, hence the pause.
    let timer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 150);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      paintMatches([]);
      if (alone) useEditorStore.getState().setSearchMatches(null);
    };
  }, [scrollerRef, mode, path, find]);

  useEffect(() => {
    if (mode !== 'preview' || !find) return;
    // Escape closes whatever is open on top first, and only then the search.
    // Capture, so this looks before that thing has closed. Full-window ones are
    // `fixed`; the panels that drop from a bar mark themselves data-popup.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea') || document.querySelector('.fixed, [data-popup]')) return;
      useEditorStore.getState().setLiveFind(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mode, find]);
}

/** Leave the page alone if a match is already on screen, else go to the next
 *  one down, else the first. */
function scrollToMatch(root: HTMLElement, ranges: Range[]): void {
  const view = root.getBoundingClientRect();
  const next = ranges.find((r) => r.getBoundingClientRect().top >= view.top) ?? ranges[0];
  if (!next) return;
  const box = next.getBoundingClientRect();
  if (box.top >= view.top && box.bottom <= view.bottom) return;
  root.scrollTop += box.top - view.top - root.clientHeight / 2;
}
