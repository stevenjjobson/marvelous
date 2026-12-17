import { create } from 'zustand';
import type { ThemeName } from '../lib/types';

interface AppState {
  theme: ThemeName;
  // Typography overrides — null means "use the theme default for this slot".
  uiFont: string | null;
  editorFont: string | null;
  previewFont: string | null;
  editorLigatures: boolean;
  // Per-region scale (1.0 = 100%). Editor uses CSS font-size; preview uses
  // CSS `zoom`.
  editorScale: number;
  previewScale: number;
  /** Zoom of the whole window, document included. The two scales above apply
   *  on top of it. Applied by lib/zoom, which is the only caller of its setter. */
  uiScale: number;
  // Editor gutter-column visibility cycle: 0 = both shown, 1 = hide line
  // numbers, 2 = hide lint column, 3 = hide both.
  gutterVisibility: number;
  sidebarCollapsed: boolean;
  /** Hides the header row (repo pins + git badge) for non-users of it. */
  headerCollapsed: boolean;
  /** VS Code-style minimap in the CM editor panes, as an index into
   *  MINIMAP_MODES (0 = off). The toolbar's Map button cycles it rather than
   *  toggling, so fidelity and visibility share one control. */
  minimapMode: number;
  /** Pictures on the web load with the document. Off, each waits for a click
   *  (lib/remote-images) and a diagram leaves them out (lib/mermaid-render). */
  webPictures: boolean;
  /** Close-guard modal: window close was intercepted over dirty tabs. While
   *  true the modal owns the close flow — the close-requested handler
   *  preventDefaults everything (Alt+F4 spam mid-save must not destroy
   *  under a pending save/checkpoint). */
  closeGuardOpen: boolean;
  /** Ctrl+K file palette. Deliberately NOT persisted, unlike the flags above
   *  it — an app that reopened holding a search box is not resuming anything,
   *  it is interrupting. */
  paletteOpen: boolean;
  /** The last term a content scan was actually run for — the deliberate act,
   *  not every keystroke on the way to it. Shown on the status bar's search
   *  button so the thing you were looking for is still on screen after the
   *  palette closes. Session-only, like paletteOpen: a term resurrected from
   *  yesterday describes nothing you are currently doing. */
  lastSearch: string | null;
  /** A query to open the palette already holding, selected so typing replaces
   *  it. Set by the status bar's last-search button and consumed once, so
   *  Ctrl+K still opens on a clean landing state. */
  paletteSeed: string | null;
  /** Diagram opened in the full-window expand overlay, or null. Carries the
   *  RESOLVED light/dark bucket rather than the app theme so the overlay keys
   *  the same render-cache entry the inline diagram is showing — a widget's SVG
   *  can legitimately lag the store theme for a beat after a theme switch. */
  expandedDiagram: { code: string; mermaidTheme: 'default' | 'dark' } | null;

  setTheme: (theme: ThemeName) => void;
  setUiFont: (font: string | null) => void;
  setEditorFont: (font: string | null) => void;
  setPreviewFont: (font: string | null) => void;
  setEditorLigatures: (enabled: boolean) => void;
  setEditorScale: (scale: number) => void;
  setPreviewScale: (scale: number) => void;
  setUiScale: (scale: number) => void;
  setGutterVisibility: (v: number) => void;
  toggleSidebar: () => void;
  toggleHeader: () => void;
  setMinimapMode: (v: number) => void;
  setWebPictures: (load: boolean) => void;
  setCloseGuardOpen: (open: boolean) => void;
  setPaletteOpen: (open: boolean) => void;
  setLastSearch: (query: string | null) => void;
  setPaletteSeed: (seed: string | null) => void;
  setExpandedDiagram: (d: { code: string; mermaidTheme: 'default' | 'dark' } | null) => void;
}

function applyFontVar(name: '--font-ui' | '--font-editor' | '--font-preview', value: string | null) {
  if (value && value.trim()) {
    document.documentElement.style.setProperty(name, value);
  } else {
    document.documentElement.style.removeProperty(name);
  }
}

/** Persisted region scale, clamped to the same range lib/zoom enforces so a
 *  hand-edited or stale localStorage value can never render the app unusable. */
function readScale(key: string): number {
  const raw = parseFloat(localStorage.getItem(key) ?? '');
  return Number.isFinite(raw) && raw >= 0.5 && raw <= 3.0 ? raw : 1.0;
}

function applyRegionScaleVar(region: 'editor' | 'preview', scale: number) {
  const safe = Number.isFinite(scale) && scale > 0 ? scale : 1.0;
  if (region === 'editor') {
    // 13px is the editor's base font-size baked into MarkdownEditor's theme.
    document.documentElement.style.setProperty('--editor-font-size', `${(13 * safe).toFixed(2)}px`);
  } else {
    document.documentElement.style.setProperty('--preview-zoom', String(safe));
  }
}

function applyLigatures(enabled: boolean) {
  if (enabled) {
    document.documentElement.style.setProperty('--editor-font-features', '"calt", "liga", "dlig"');
    document.documentElement.style.setProperty('--editor-font-variant-ligatures', 'contextual common-ligatures discretionary-ligatures');
  } else {
    document.documentElement.style.setProperty('--editor-font-features', '"calt" 0, "liga" 0');
    document.documentElement.style.setProperty('--editor-font-variant-ligatures', 'none');
  }
}

export const useAppStore = create<AppState>((set) => ({
  theme: (localStorage.getItem('marvelous-theme') as ThemeName) || 'dark-2026',
  uiFont: null,
  editorFont: null,
  previewFont: null,
  editorLigatures: false,
  editorScale: readScale('marvelous-editor-scale'),
  previewScale: readScale('marvelous-preview-scale'),
  uiScale: readScale('marvelous-ui-scale'),
  gutterVisibility: (() => {
    const raw = parseInt(localStorage.getItem('marvelous-gutter-visibility') ?? '0', 10);
    return Number.isInteger(raw) && raw >= 0 && raw <= 3 ? raw : 0;
  })(),
  sidebarCollapsed: localStorage.getItem('marvelous-sidebar-collapsed') === 'true',
  headerCollapsed: localStorage.getItem('marvelous-header-collapsed') === 'true',
  minimapMode: (() => {
    const raw = localStorage.getItem('marvelous-minimap-mode');
    if (raw !== null) {
      const n = parseInt(raw, 10);
      // Lower bound only. An index past the end of MINIMAP_MODES resolves to
      // 'off' at the read site and the toolbar's modulo cycle pulls it back in
      // range on the next click, so this does not need to know the mode count
      // — which keeps the store from importing an editor component.
      if (Number.isInteger(n) && n >= 0) return n;
    }
    // Migrate the superseded on/off flag: previously-enabled lands on the
    // silhouette mode, which is exactly what that flag used to draw.
    return localStorage.getItem('marvelous-minimap') === 'false' ? 0 : 1;
  })(),
  webPictures: localStorage.getItem('marvelous-web-pictures') !== 'false',
  closeGuardOpen: false,
  paletteOpen: false,
  lastSearch: null,
  paletteSeed: null,
  expandedDiagram: null,

  setTheme: (theme) => {
    localStorage.setItem('marvelous-theme', theme);
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },

  setUiFont: (font) => {
    applyFontVar('--font-ui', font);
    set({ uiFont: font });
  },
  setEditorFont: (font) => {
    applyFontVar('--font-editor', font);
    set({ editorFont: font });
  },
  setPreviewFont: (font) => {
    applyFontVar('--font-preview', font);
    set({ previewFont: font });
  },
  setEditorLigatures: (enabled) => {
    applyLigatures(enabled);
    set({ editorLigatures: enabled });
  },
  setEditorScale: (scale) => {
    localStorage.setItem('marvelous-editor-scale', String(scale));
    applyRegionScaleVar('editor', scale);
    set({ editorScale: scale });
  },
  setPreviewScale: (scale) => {
    localStorage.setItem('marvelous-preview-scale', String(scale));
    applyRegionScaleVar('preview', scale);
    set({ previewScale: scale });
  },
  setUiScale: (scale) => {
    localStorage.setItem('marvelous-ui-scale', String(scale));
    set({ uiScale: scale });
  },
  setGutterVisibility: (v) => {
    localStorage.setItem('marvelous-gutter-visibility', String(v));
    set({ gutterVisibility: v });
  },

  toggleSidebar: () => togglePersisted('marvelous-sidebar-collapsed', 'sidebarCollapsed'),
  toggleHeader: () => togglePersisted('marvelous-header-collapsed', 'headerCollapsed'),
  setMinimapMode: (v) => {
    localStorage.setItem('marvelous-minimap-mode', String(v));
    set({ minimapMode: v });
  },
  setWebPictures: (load) => {
    localStorage.setItem('marvelous-web-pictures', String(load));
    set({ webPictures: load });
  },
  setCloseGuardOpen: (open) => set({ closeGuardOpen: open }),
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  setLastSearch: (query) => set({ lastSearch: query }),
  setPaletteSeed: (seed) => set({ paletteSeed: seed }),
  setExpandedDiagram: (d) => set({ expandedDiagram: d }),
}));

// One shared localStorage-persisted boolean toggle for the three flags above.
function togglePersisted(
  storageKey: string,
  prop: 'sidebarCollapsed' | 'headerCollapsed',
) {
  useAppStore.setState((state) => {
    const next = !state[prop];
    localStorage.setItem(storageKey, String(next));
    return { [prop]: next } as Partial<AppState>;
  });
}
