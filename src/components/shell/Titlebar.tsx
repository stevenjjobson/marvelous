import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, PanelTopClose, PanelTopOpen, Square, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import mark from '../../assets/branding/mark.png';
import wordmark from '../../assets/branding/wordmark.png';

const win = getCurrentWindow();

/**
 * Custom themed titlebar (decorations:false). The root is a "deep" drag
 * region — children drag too, but Tauri's injected handler excludes BUTTON
 * elements, so the window controls stay clickable without extra wiring.
 * Double-click-maximize also comes from the drag region.
 */
/** `document` names the open document beside the wordmark (the viewer, which
 *  has no tabs to name it). `edition` follows the wordmark (Pad, in the full
 *  app). `headerToggle` adds the button that shows and
 *  hides the bar below (the full app's repo bar). */
export function Titlebar({ document, edition, headerToggle = false }: { document?: string; edition?: string; headerToggle?: boolean } = {}) {
  const [maximized, setMaximized] = useState(false);
  const headerCollapsed = useAppStore((s) => s.headerCollapsed);
  const toggleHeader = useAppStore((s) => s.toggleHeader);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void win.isMaximized().then((m) => { if (alive) setMaximized(m); });
    void win
      .onResized(() => { void win.isMaximized().then((m) => { if (alive) setMaximized(m); }); })
      .then((fn) => { if (alive) unlisten = fn; else fn(); });
    return () => { alive = false; unlisten?.(); };
  }, []);

  const controlClass =
    'w-[46px] h-full flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] transition-colors';

  return (
    <div
      data-tauri-drag-region="deep"
      className="h-8 shrink-0 flex items-center bg-[var(--color-bg-secondary)] border-b border-[var(--color-border)] select-none"
    >
      <div className="flex items-center gap-2 px-3">
        <img src={mark} draggable={false} alt="" className="h-4 w-auto" />
        <img src={wordmark} draggable={false} alt="Marvelous" className="h-[15px] w-auto opacity-90" />
        {edition && <span className="text-[12px] font-semibold leading-none text-[var(--color-accent)]">{edition}</span>}
      </div>
      {document && (
        <div className="min-w-0 flex-1 h-full flex items-center justify-center px-3 text-[11px] text-[var(--color-text-secondary)]">
          <span className="truncate">{document}</span>
        </div>
      )}
      <div className={document ? 'w-[60px] h-full' : 'flex-1 h-full'} />
      {headerToggle && (<>
      <button
        onClick={toggleHeader}
        title={headerCollapsed ? 'Show repo bar' : 'Hide repo bar'}
        className="h-full px-2 flex items-end group cursor-pointer"
      >
        {/* Tab, not a button: while the repo bar is showing, this docks to the
            titlebar's bottom edge wearing the bar's own accent tint, with no
            bottom border and a -1px nudge so it covers the titlebar rule and
            reads as physically continuous with the band below. Collapsed, it
            undocks into a free-floating outlined chip — the shape itself says
            whether anything is attached. */}
        <span
          className={`flex items-center justify-center w-[26px] h-[21px] border border-[var(--color-border)] transition-colors group-hover:bg-[var(--color-bg-hover)]
            ${headerCollapsed
              ? 'mb-[5px] rounded-[var(--radius-sm)] bg-transparent text-[var(--color-text-muted)] group-hover:text-[var(--color-text-primary)]'
              : 'relative z-10 -mb-px rounded-t-[var(--radius-sm)] border-b-0 bg-[var(--color-accent-muted)] text-[var(--color-accent)]'
            }`}
        >
          {headerCollapsed ? <PanelTopOpen size={13} /> : <PanelTopClose size={13} />}
        </span>
      </button>
      <div className="w-px h-4 self-center bg-[var(--color-border)] shrink-0" />
      </>)}
      <div className="flex h-full shrink-0">
        <button onClick={() => void win.minimize()} title="Minimize" className={controlClass}>
          <Minus size={14} />
        </button>
        <button
          onClick={() => void win.toggleMaximize()}
          title={maximized ? 'Restore' : 'Maximize'}
          className={controlClass}
        >
          {maximized ? <Copy size={12} /> : <Square size={12} />}
        </button>
        <button
          onClick={() => void win.close()}
          title="Close"
          className="w-[46px] h-full flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-error)] hover:text-white transition-colors"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
