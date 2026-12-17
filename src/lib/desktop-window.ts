/** Make the webview behave like a desktop window. Call once at startup, from
 *  module scope. */
export function initDesktopWindow(): void {
  // The WebView supplies its own context menu — Reload, Back, Inspect — wherever
  // nothing handles the event. A desktop application should never present that,
  // so it is suppressed globally and the surfaces that deserve a menu render
  // their own.
  //
  // Plain text fields keep theirs: the system menu there carries cut/copy/paste
  // AND spellcheck suggestions, which would cost real work to reproduce and are
  // what a user expects in a text box. The CodeMirror panes are excluded from
  // that carve-out despite being contenteditable — they have their own menu.
  window.addEventListener('contextmenu', (e) => {
    const el = e.target as HTMLElement | null;
    if (el?.closest('input, textarea')) return;
    e.preventDefault();
  });

  // Nor should it reload: that drops every open tab with its unsaved edits, and
  // the close guard never hears of it. Captured, so nothing can handle it first.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyR')) e.preventDefault();
  }, true);
}
