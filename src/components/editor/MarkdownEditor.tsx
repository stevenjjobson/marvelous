import CodeMirror, { ExternalChange } from '@uiw/react-codemirror';
import { isolateHistory } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { yaml } from '@codemirror/lang-yaml';
import { EditorView, Decoration, type DecorationSet, WidgetType, hoverTooltip, gutter, GutterMarker, ViewPlugin, keymap, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, StateField, StateEffect, EditorSelection, EditorState, Prec, type Extension, type Range } from '@codemirror/state';
import { autocompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { search, SearchQuery, setSearchQuery, openSearchPanel, searchPanelOpen, getSearchQuery } from '@codemirror/search';
import type { LiveFind } from '../../lib/rendered-find';
import { HighlightStyle, LanguageDescription, syntaxHighlighting, syntaxTree, foldable, foldedRanges, foldEffect, unfoldEffect, codeFolding } from '@codemirror/language';
import { layoutMinimap, layoutFactsEffect, MINIMAP_MODES, type MinimapMode } from './minimap';
import { tags as t } from '@lezer/highlight';
import { invoke } from '@tauri-apps/api/core';
import { useEditorStore, editorLanguageForPath, type EditorLanguage } from '../../stores/editorStore';
import { useAppStore } from '../../stores/appStore';
import { appParts } from '../../lib/app-parts';
import { setActiveEditorView, clearActiveEditorView } from './editorViewRef';
import { keepState, resumeState } from '../../lib/editor-states';
import { openFileByPath } from '../../lib/open-file';
import { cleanOnLoad, cleanOnPaste } from '../../lib/content-filters';
import { linkTargets } from '../../lib/link-targets';
import { classifySourceLine } from '../../lib/markdown-line';
import { basename } from '../../lib/path';
import { wikilinkRe, resolveWikilink } from '../../lib/wikilink';
import type { MarkdownFileEntry } from '../../lib/types';
import { locateTableCell, escapeCell } from '../../lib/markdown-table-edit';
import { TABLE_CELL_MAX_CH } from '../../lib/table-layout';
import {
  pickMermaidTheme, getCachedMermaidSvg, queueMermaidRender, mermaidCacheKey,
  knownMermaidHeight, recordMermaidHeight, prewarmMermaid,
} from '../../lib/mermaid-render';
import { recordWidgetHeight, knownWidgetHeight } from '../../lib/widget-heights';
import { embeddable, embedObject, decodeAddress, type Embed } from '../../lib/object-embed';
import { objectTypeFor } from '../../lib/object-types';
import { isBlocked as imageBlocked, approveRemoteImage, imageHost, imageSource, isRemoteImage } from '../../lib/remote-images';
import { attachPanZoom, type PanZoomHandle, type PanZoomState } from '../../lib/pan-zoom';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import { useMemo, useEffect, useRef, useState } from 'react';

/** Ceiling on a rendered inline image, in px. Shared with the height prewarm
 *  below rather than written twice: the prewarm banks a height for images it
 *  has never displayed, and an estimate that ignores this cap is wrong by
 *  however much taller the image would have been. */
const LP_IMG_MAX_HEIGHT = 320;

/**
 * Announce that the height map learned something, so everything drawn from it
 * hears about it.
 *
 * Banking a height is not the same as publishing one. CodeMirror only re-reads
 * `estimatedHeight` when the decoration is rebuilt, and the minimap only
 * re-folds its layout on `layoutFactsEffect` — so a height recorded and left
 * there changes nothing that is already on screen. The background prewarm has
 * always announced its findings (`settled`); a widget that learns its OWN
 * height asynchronously did not, which never showed while the prewarm reached
 * every image first. Click-to-load changed that: a remote image is skipped by
 * the prewarm by design, so the widget's `onload` is now the FIRST time that
 * height is ever known, down the path that told nobody.
 *
 * Coalesced on the same 120ms as `settled`, so a burst of images finishing
 * together costs one rebuild rather than one each.
 */
let layoutFactsTimer: number | undefined;
function announceLayoutFacts(view: EditorView): void {
  window.clearTimeout(layoutFactsTimer);
  layoutFactsTimer = window.setTimeout(() => {
    if (view.dom.isConnected) view.dispatch({ effects: layoutFactsEffect.of(null) });
  }, 120);
}

export const editorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--color-bg-editor)',
    color: 'var(--color-text-primary)',
    fontSize: 'var(--editor-font-size, 13px)',
    fontFamily: 'var(--font-editor)',
    fontFeatureSettings: 'var(--editor-font-features, "calt" 0, "liga" 0)',
    fontVariantLigatures: 'var(--editor-font-variant-ligatures, none)',
    height: '100%',
  },
  '& .cm-scroller': {
    fontFamily: 'var(--font-editor)',
    fontFeatureSettings: 'var(--editor-font-features, "calt" 0, "liga" 0)',
    fontVariantLigatures: 'var(--editor-font-variant-ligatures, none)',
    lineHeight: '1.6',
  },
  '.cm-content': {
    caretColor: 'var(--color-accent)',
    padding: '16px',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--color-accent)',
  },
  '&.cm-focused .cm-cursor': {
    borderLeftColor: 'var(--color-accent)',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--color-bg-hover)',
  },
  '.cm-selectionBackground': {
    backgroundColor: 'var(--color-accent-muted) !important',
  },
  '&.cm-focused .cm-selectionBackground': {
    backgroundColor: 'var(--color-accent-muted) !important',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--color-bg-editor)',
    color: 'var(--color-text-muted)',
    border: 'none',
    borderRight: '1px solid var(--color-border)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--color-bg-hover)',
  },
  // Gutter-column visibility cycle (see gutterVisibilityField): a hidden .cm-gutter is
  // display:none'd, and since .cm-gutters is a flex row the column collapses and the
  // content reclaims its horizontal width. The class rides editorAttributes on .cm-editor.
  // `!important` is REQUIRED — CM's base theme sets `.cm-gutter { display: flex !important }`,
  // so a plain `display: none` loses; this selector is more specific, so among !important
  // rules it wins.
  '&.cm-gv-hide-num .cm-lineNumbers': {
    display: 'none !important',
  },
  '&.cm-gv-hide-lint .cm-gutter-lint': {
    display: 'none !important',
  },
  '&.cm-gv-hide-struct .cm-structure-gutter': {
    display: 'none !important',
  },
  // All three columns hidden → drop the gutters' right border so nothing remains of the
  // gutter region (otherwise a 1px rule lingers at the content's left edge).
  '&.cm-gv-hide-num.cm-gv-hide-lint.cm-gv-hide-struct .cm-gutters': {
    borderRight: 'none',
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--color-bg-hover)',
    color: 'var(--color-text-muted)',
    border: 'none',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--color-bg-secondary)',
    color: 'var(--color-text-primary)',
    border: '1px solid var(--color-border)',
  },
  '.cm-panels': {
    backgroundColor: 'var(--color-bg-secondary)',
    color: 'var(--color-text-primary)',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid var(--color-border)',
  },
  '.cm-panels.cm-panels-bottom': {
    borderTop: '1px solid var(--color-border)',
  },
  '.cm-searchMatch': {
    backgroundColor: 'var(--color-accent-muted)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--color-accent-muted)',
    outline: '1px solid var(--color-accent)',
  },
  // Passive same-word highlight (highlightSelectionMatches) — deliberately weaker
  // than real search hits so it never competes with .cm-searchMatch.
  '.cm-selectionMatch': {
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 14%, transparent)',
  },
  // ── Search panel (Ctrl+F) controls — theme-aware ──
  // CM's base theme styles .cm-textfield / .cm-button for a LIGHT editor (white inputs, gray
  // gradient buttons), and with theme="none" the editor falls into that light variant — so on
  // dark app themes the Ctrl+F panel's inputs and buttons rendered light and clashed. The
  // panel surface (.cm-panels bg/text) is already themed above; these re-skin the controls
  // inside it with theme vars so the whole panel tracks all 12 themes. (.cm-textfield /
  // .cm-button are themed un-scoped so the goto-line dialog inherits the same skin.)
  '.cm-textfield': {
    backgroundColor: 'var(--color-bg-input)',
    color: 'var(--color-text-primary)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
  },
  '.cm-textfield:focus': {
    outline: 'none',
    borderColor: 'var(--color-accent)',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--color-bg-hover)',
    color: 'var(--color-text-primary)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
  },
  '.cm-button:hover': {
    backgroundColor: 'var(--color-bg-active)',
    borderColor: 'var(--color-accent)',
  },
  '.cm-button:active': {
    backgroundImage: 'none',
    backgroundColor: 'var(--color-accent-muted)',
  },
  '.cm-panel.cm-search label': {
    color: 'var(--color-text-secondary)',
  },
  '.cm-panel.cm-search input[type=checkbox]': {
    accentColor: 'var(--color-accent)',
  },
  '.cm-panel.cm-search [name=close]': {
    color: 'var(--color-text-muted)',
    cursor: 'pointer',
    fontSize: '16px',
    lineHeight: '1',
  },
  '.cm-panel.cm-search [name=close]:hover': {
    color: 'var(--color-text-primary)',
  },
  '.cm-matchingBracket': {
    backgroundColor: 'var(--color-accent-muted)',
    color: 'var(--color-accent)',
  },
  // Author-time hygiene diagnostics (Track 11 T1a) — theme-aware squiggles.
  // Override the lint extension's fixed-color SVG underline with a wavy
  // text-decoration keyed off theme CSS vars so it tracks all 12 themes.
  '.cm-lintRange-warning': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--color-warning)',
    textDecorationSkipInk: 'none',
  },
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--color-error)',
    textDecorationSkipInk: 'none',
  },
  '.cm-tooltip.cm-tooltip-lint': {
    backgroundColor: 'var(--color-bg-secondary)',
    color: 'var(--color-text-primary)',
    border: '1px solid var(--color-border)',
  },
  '.cm-diagnostic': {
    fontFamily: 'var(--font-editor)',
    fontSize: '11px',
    padding: '4px 8px',
  },
  '.cm-diagnostic-warning': {
    borderLeft: '3px solid var(--color-warning)',
  },
  '.cm-diagnostic-error': {
    borderLeft: '3px solid var(--color-error)',
  },
  // Lint gutter markers — theme-colored dots (replace the extension's fixed
  // SVG icons). Hover shows the line's diagnostics (native lintGutter behavior).
  '.cm-gutter-lint': {
    width: '0.9em',
  },
  '.cm-gutter-lint .cm-gutterElement': {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  '.cm-lint-marker': {
    backgroundImage: 'none',
    borderRadius: '50%',
    width: '0.55em',
    height: '0.55em',
  },
  '.cm-lint-marker-warning': {
    backgroundColor: 'var(--color-warning)',
  },
  '.cm-lint-marker-error': {
    backgroundColor: 'var(--color-error)',
  },
  // 2-char structure gutter (Track 5c) — per-line markdown-role glyphs, read from
  // the lezer tree. Theme-colored via existing chrome vars (no new --color-* vars).
  '.cm-structure-gutter': {
    minWidth: '1.7em',
  },
  '.cm-structure-gutter .cm-gutterElement': {
    display: 'flex',
    // TOP-align the glyph (not center): CM's line-number gutter top-aligns its number, so
    // centering the structure glyph floats it to the middle of any line taller than the
    // glyph — most visibly on headings (the H3 sat centered while its line number sat at
    // the top). flex-start lines the glyph up with the line number. Horizontal centering
    // (justifyContent) is unchanged.
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  '.cm-struct': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.7em',
    letterSpacing: '-0.02em',
    opacity: '0.85',
    userSelect: 'none',
  },
  '.cm-struct-h1, .cm-struct-h2, .cm-struct-h3': {
    color: 'var(--color-accent)',
    fontWeight: 'bold',
  },
  '.cm-struct-h4, .cm-struct-h5, .cm-struct-h6': {
    color: 'var(--color-accent)',
    fontWeight: '600',
  },
  '.cm-struct-ulist, .cm-struct-olist, .cm-struct-quote': {
    color: 'var(--color-text-secondary)',
  },
  '.cm-struct-code': {
    color: 'var(--color-info)',
  },
  '.cm-struct-table, .cm-struct-rule': {
    color: 'var(--color-text-muted)',
  },
  // Graphical glyphs for rendered Table / mermaid block widgets (live-preview). A block
  // replace collapses the construct's source lines into one widget, so lineMarker never
  // fires for them — widgetMarker draws these in the otherwise-blank structure cell. Sized
  // in px (independent of the 0.7em text-glyph scale); the SVG inherits color via
  // currentColor from the cm-struct-table / cm-struct-code class. marginTop nudges the icon
  // down to sit near the rendered block's padded top edge (one-number tweak if it drifts).
  '.cm-struct-icon': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    // Box is one line-height tall; the gutter cell top-aligns it, so the 13px glyph centers
    // on the block's FIRST line — lining the icon up with the line-number vertical rhythm
    // (the block widget has no line number of its own to sit beside).
    height: '1.6em',
    opacity: '0.85',
    userSelect: 'none',
  },
  '.cm-struct-icon svg': {
    width: '13px',
    height: '13px',
    display: 'block',
  },
  // Clickable affordance on a rendered block's structure-gutter strip: at rest it's just a
  // pointer cursor (no persistent mark), and hovering tints the whole strip with the theme
  // accent to signal "click to edit this block as text". The click is wired in
  // structureGutter's mousedown — it reveals the block's raw source.
  '.cm-struct-block-edit': {
    cursor: 'pointer',
  },
  '.cm-struct-block-edit:hover': {
    backgroundColor: 'var(--color-accent-muted)',
  },
  // Foldable structure cells (heading / fenced code) — the glyph doubles as the
  // fold toggle (the dropped fold gutter's job). Folded shows a collapsed chip.
  '.cm-structure-gutter .cm-structElt-foldable': {
    cursor: 'pointer',
    borderRadius: '3px',
  },
  '.cm-structure-gutter .cm-structElt-foldable:hover': {
    backgroundColor: 'var(--color-bg-hover)',
  },
  '.cm-structure-gutter .cm-structElt-folded': {
    cursor: 'pointer',
    borderRadius: '3px',
    backgroundColor: 'var(--color-accent-muted)',
  },
  // Live-preview (Track 5d) — inline render styling. Color/weight come from
  // markdownHighlightStyle; live-preview adds heading SIZE (kept under the 1.6
  // line-height so the line box doesn't grow → no fast-scroll measure staleness).
  // Headings sized via LINE-level decorations (font-size on the whole .cm-line, which
  // CodeMirror measures correctly → gutter + selection stay aligned, unlike an inline
  // mark font-size). Color also comes from markdownHighlightStyle underneath.
  '.cm-lp-hline1': { fontSize: '1.6em', fontWeight: 'bold', lineHeight: '1.3' },
  '.cm-lp-hline2': { fontSize: '1.4em', fontWeight: 'bold', lineHeight: '1.3' },
  '.cm-lp-hline3': { fontSize: '1.2em', fontWeight: 'bold', lineHeight: '1.3' },
  '.cm-lp-hline4': { fontSize: '1.1em', fontWeight: '600', lineHeight: '1.35' },
  '.cm-lp-hline5': { fontSize: '1.05em', fontWeight: '600', lineHeight: '1.4' },
  '.cm-lp-hline6': { fontSize: '1em', fontWeight: '600', lineHeight: '1.4' },
  // Markers are an anchor down the left edge, not punctuation — same treatment
  // as prose.css's ::marker. `line-height: 1` is load-bearing: an inline box
  // scaled to 1.15em would otherwise compute its line-height from the inherited
  // 1.5 and grow the line box, so list lines would sit taller than plain ones
  // and CM6's height map — which positions both gutters and the minimap — would
  // measure a document with uneven rhythm.
  // Hanging indent for a wrapped list item. --hang is written per line by the
  // live-preview plugin in `ch`, so the pair cancels on the first line (which
  // still carries its own leading whitespace as content) and offsets every
  // wrapped line to the item's text column.
  '.cm-lp-hang': {
    textIndent: 'calc(var(--hang, 0ch) * -1)',
    paddingLeft: 'var(--hang, 0ch)',
  },
  '.cm-lp-bullet, .cm-lp-olmark': {
    color: 'var(--color-accent)',
    fontWeight: '600',
    fontSize: '1.15em',
    lineHeight: '1',
  },
  // Task-list checkbox (replaces `[ ]`/`[x]`). A replace-widget box, so its margin
  // is layout-safe (unlike padding on an inline MARK, which desyncs measurement).
  // Sized in `ch` to occupy exactly the 2 columns the hidden `- ` gave up, so a
  // task item's wrapped lines land on the same column as a plain bullet's (see
  // .cm-lp-hang). 1.6ch is ~12.5px at the 13px base — near the platform default.
  '.cm-lp-task': {
    cursor: 'pointer',
    verticalAlign: 'middle',
    width: '1.6ch',
    height: '1.6ch',
    marginRight: '0.4ch',
    accentColor: 'var(--color-accent)',
  },
  // The widget's stable root (see ImageWidget.toDOM). Sized like the image it
  // usually contains so wrapping the img in it changes no layout.
  '.cm-lp-img-wrap': {
    display: 'inline-block',
    maxWidth: '100%',
    verticalAlign: 'top',
  },
  '.cm-lp-embed': {
    display: 'inline-block',
    width: '100%',
    verticalAlign: 'top',
    cursor: 'default',
  },
  '.cm-lp-img': {
    maxWidth: '100%',
    maxHeight: `${LP_IMG_MAX_HEIGHT}px`,
    borderRadius: 'var(--radius-sm)',
    display: 'inline-block',
    verticalAlign: 'top',
  },
  '.cm-lp-img-fallback': {
    color: 'var(--color-text-muted)',
    fontStyle: 'italic',
  },
  // Held-back remote image. Reads as an affordance rather than an error: the
  // image is fine, it just has not been asked for yet.
  '.cm-lp-img-gate': {
    font: 'inherit',
    color: 'var(--color-text-secondary)',
    backgroundColor: 'var(--color-bg-secondary)',
    border: '1px dashed var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    padding: '2px 8px',
    cursor: 'pointer',
  },
  '.cm-lp-img-gate:hover': {
    color: 'var(--color-text-primary)',
    borderColor: 'var(--color-accent)',
  },
  '.cm-lp-strong': { fontWeight: 'bold' },
  '.cm-lp-em': { fontStyle: 'italic' },
  '.cm-lp-strike': { textDecoration: 'line-through' },
  '.cm-lp-code': {
    // NO horizontal padding/margin: on an inline mark decoration it desyncs
    // CodeMirror's character-position measurement → offset cursor & selection.
    // Background + radius are paint-only, so they're layout-safe.
    backgroundColor: 'var(--color-bg-primary)',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--color-accent)',
  },
  '.cm-lp-link': {
    color: 'var(--color-info)',
    textDecoration: 'underline',
    cursor: 'pointer',
  },
  '.cm-lp-wikilink': {
    color: 'var(--color-accent)',
    textDecoration: 'underline',
    textDecorationStyle: 'dashed',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
  },
  // Line decorations (applied to .cm-line). The left border + padding persist on
  // reveal too (only the `>` mark toggles), so the quote block stays stable.
  '.cm-lp-quote': {
    borderLeft: '3px solid var(--color-accent)',
    paddingLeft: '10px',
    color: 'var(--color-text-muted)',
    fontStyle: 'italic',
  },
  '.cm-lp-hr': {
    borderBottom: '2px solid var(--color-border)',
  },
  // Table (Track 5e) — block widget rendered read-only from the markdown source.
  // The scroll box is the WRAPPER, not the table: an element cannot both size to
  // its content and scroll itself, and sizing to content is what a wide table
  // needs. Putting overflowX on the table (as this did until 2026-08-04) left the
  // table constrained to the container, so auto table layout wrapped every cell to
  // fit and the overflow never fired.
  '.cm-lp-table-scroll': {
    display: 'block',
    overflowX: 'auto',
    // width:0 + min-width:100%, NOT max-width:100%. A scroll box still reports its
    // MAX-content width to the parent's intrinsic sizing, so with max-width the wide
    // table inflated the whole content column and every paragraph outside the table
    // stretched with it. A specified width of 0 contributes nothing upward (the
    // percentage min-width is cyclic during that pass, so it resolves to 0 too),
    // while min-width:100% still fills the pane once the parent width is definite.
    // Net effect: the scroll is sealed at the object, which is the point.
    width: 0,
    minWidth: '100%',
    // Vertical spacing is PADDING, not margin, and it belongs on whichever element
    // is the widget ROOT (now this wrapper). CM6 measures a block widget's height
    // via getBoundingClientRect().height (the border-box) to build the height map
    // that positions BOTH the line-number gutter and the structure gutter — and
    // margins live OUTSIDE the border-box. An 8px-top+8px-bottom margin would be
    // 16px of real layout height the gutters never count, drifting them up by 16px
    // per table and accumulating down the document (never self-correcting, since
    // getBoundingClientRect never includes margin). Padding is inside the
    // border-box → measured → gutters stay aligned. The table bg is transparent,
    // so 8px padding reads identically to the old margin gap.
    padding: '8px 0',
  },
  '.cm-lp-table': {
    // Natural unwrapped width — this is what gives the wrapper something to scroll.
    width: 'max-content',
    maxWidth: 'none',
    borderCollapse: 'collapse',
    fontSize: '0.95em',
  },
  '.cm-lp-table th, .cm-lp-table td': {
    border: '1px solid var(--color-border)',
    padding: '4px 10px',
    // The one brake on width: max-content. Without it a single sentence-length
    // cell drags the whole table out past any useful scroll distance.
    maxWidth: `${TABLE_CELL_MAX_CH}ch`,
  },
  '.cm-lp-table th': {
    backgroundColor: 'var(--color-bg-secondary)',
    fontWeight: 'bold',
  },
  '.cm-lp-table td:hover, .cm-lp-table th:hover': { cursor: 'text' },
  '.cm-lp-cell-editing': {
    outline: '2px solid var(--color-accent)',
    outlineOffset: '-2px',
    backgroundColor: 'var(--color-bg-primary)',
  },
  // Mermaid (Track 5e) — block widget, lazily rendered SVG centered on a panel.
  // The OUTER wrapper is the element CM measures, so it owns the vertical spacing as
  // PADDING (same reason as .cm-lp-table: CM6 sizes block widgets by border-box height,
  // so a margin here would be uncounted and drift the gutters cumulatively). The visible
  // panel sits INSIDE with its own padding/bg/radius and carries NO margin — keeping a
  // transparent 8px gap above/below the panel while the wrapper's measured height matches
  // exactly what's painted. The error variant swaps onto the inner panel, so it too is
  // margin-free (the wrapper still supplies the gap).
  '.cm-lp-mermaid-wrap': {
    padding: '8px 0',
  },
  '.cm-lp-mermaid': {
    display: 'flex',
    justifyContent: 'center',
    backgroundColor: 'var(--color-bg-primary)',
    borderRadius: 'var(--radius-md)',
    padding: '8px',
    // Was overflowX:auto, which never had anything to scroll: mermaid emits the
    // SVG at width:100% with a max-width, so a diagram always auto-fits its
    // column and can't overflow. Zoom is what makes content exceed this box now,
    // and it is clipped here rather than scrolled — panning is the way out.
    overflow: 'hidden',
    // Anchors the control cluster, which is absolute so it adds no layout height.
    position: 'relative',
  },
  // The transform target. flex:1 1 100% + min-width:0 makes this EXACTLY the
  // panel's content width, so the SVG's width:100% resolves against the same box
  // it did before this layer existed. Against a shrink-to-fit intermediate it
  // would resolve to max-content instead, changing the diagram's painted size
  // and with it this widget's MEASURED height — which drifts both gutters
  // cumulatively down the document, since CM6 builds its height map from that.
  '.cm-lp-mermaid-layer': {
    flex: '1 1 100%',
    minWidth: 0,
    // Must NOT stretch. A flex item defaults to align-items:stretch, which would
    // pin this layer to the viewport's height — and pan/zoom measures THIS
    // element to decide whether there is anything to pan. Stretched, a diagram
    // taller than its viewport reports as fitting, and vertical panning is dead
    // at every zoom level. Sizing to content is what makes tall diagrams
    // reachable.
    alignSelf: 'flex-start',
  },
  // justify-content:center now centres the full-width layer rather than the SVG,
  // so the SVG has to centre itself.
  '.cm-lp-mermaid svg': {
    display: 'block',
    marginInline: 'auto',
  },
  '.cm-lp-mermaid-controls': {
    position: 'absolute',
    top: '4px',
    right: '4px',
    display: 'flex',
    gap: '4px',
    opacity: 0,
    transition: 'opacity 120ms ease',
    zIndex: 1,
  },
  '.cm-lp-mermaid:hover .cm-lp-mermaid-controls': { opacity: 1 },
  '.cm-lp-mermaid-btn': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '22px',
    height: '22px',
    padding: 0,
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    backgroundColor: 'var(--color-bg-secondary)',
    color: 'var(--color-text-secondary)',
    cursor: 'pointer',
  },
  '.cm-lp-mermaid-btn:hover': {
    color: 'var(--color-text-primary)',
    borderColor: 'var(--color-accent)',
  },
  // Reset earns its place only once there is a zoom to undo.
  '.cm-lp-mermaid-reset': { display: 'none' },
  '.cm-lp-mermaid-zoomed .cm-lp-mermaid-reset': { display: 'flex' },
  '.cm-lp-mermaid-error': {
    color: 'var(--color-error)',
    fontStyle: 'italic',
    padding: '8px',
    whiteSpace: 'pre-wrap',
  },
});

// Machine-written layers an app knows how to remove are removed on load
// (editorStore.openFile / reloadTab via lib/content-filters), so the document
// never contains them and no masking decoration is needed.

// ── Wikilink autocomplete ──
// Reads the store's list at the moment of typing. A copy kept here loaded once
// per launch, so it never learned a new note and went on suggesting the
// previous folder's notes after a workspace switch.
function wikilinkCompletion(context: CompletionContext): CompletionResult | null {
  // Match [[ followed by partial text
  const match = context.matchBefore(/\[\[([^\]]*)/);
  if (!match) return null;

  const prefix = match.text.slice(2).toLowerCase(); // text after [[
  const from = match.from + 2; // position after [[

  const options = linkTargets()
    .map((f) => f.title)
    .filter(name => name.toLowerCase().includes(prefix))
    .slice(0, 20)
    .map(name => ({
      label: name,
      apply: `${name}]]`,
      type: 'text' as const,
    }));

  if (options.length === 0) return null;
  return { from, options };
}

const wikilinkAutocomplete = autocompletion({
  override: [wikilinkCompletion],
  activateOnTyping: true,
});

// ── Wikilink resolution (shared by the hover preview + live-preview click) ──
// Asks the app's link targets (lib/link-targets), as Preview does; the
// MATCHING RULE lives in lib/wikilink, so the preview pane and the rename
// rewriter decide the same way this does.
async function resolveWikilinkFile(target: string): Promise<MarkdownFileEntry | null> {
  return resolveWikilink(target, linkTargets());
}

// ── Wikilink hover preview ──
const wikilinkHover = hoverTooltip((view, pos) => {
  const line = view.state.doc.lineAt(pos);
  const text = line.text;
  const offset = pos - line.from;

  // Find [[...]] around the cursor position
  let start = text.lastIndexOf('[[', offset);
  if (start === -1) return null;
  let end = text.indexOf(']]', start);
  if (end === -1 || end < offset - 2) return null;

  const linkName = text.slice(start + 2, end);
  if (!linkName) return null;

  return {
    pos: line.from + start,
    end: line.from + end + 2,
    above: true,
    create() {
      const dom = document.createElement('div');
      dom.className = 'cm-wikilink-tooltip';
      dom.style.cssText = 'max-width:300px;padding:6px 8px;font-size:10px;line-height:1.4;color:var(--color-text-secondary);background:var(--color-bg-secondary);border:1px solid var(--color-border);border-radius:4px;';
      dom.textContent = `Loading ${linkName}...`;
      let cancelled = false;

      // Resolve by filename stem OR title (tolerant), then read for the preview.
      resolveWikilinkFile(linkName)
        .then((match) => {
          if (cancelled) return;
          if (!match) {
            dom.textContent = `${linkName} — not found`;
            dom.style.fontStyle = 'italic';
            return;
          }
          return invoke<string>('read_file', { path: match.path });
        })
        .then((content) => {
          if (cancelled || !content) return;
          // Cleaned as a tab is on load, then frontmatter dropped for the preview
          let body = cleanOnLoad(content);
          if (body.startsWith('---')) {
            const endIdx = body.indexOf('\n---\n', 4);
            if (endIdx > 0) body = body.slice(endIdx + 5);
          }
          const preview = body.trim().slice(0, 200);
          dom.textContent = preview + (body.length > 200 ? '...' : '');
        })
        .catch(() => {
          if (!cancelled) {
            dom.textContent = `${linkName} — preview unavailable`;
            dom.style.fontStyle = 'italic';
          }
        });

      return {
        dom,
        destroy() { cancelled = true; },
      };
    },
  };
});

// ── Theme-aware syntax highlighting (Phase 14.3 Track 5a) ──
// Maps markdown + embedded-code Lezer tags onto a per-theme --color-syntax-*
// palette (sourced from each theme's VSCode origin), with a semantic-var
// fallback so a theme that hasn't defined the palette yet still degrades
// gracefully instead of rendering uncolored. basicSetup's defaultHighlightStyle
// is fallback-only, so this takes precedence. Headings/links reuse the chrome
// accent/info vars (markdown structure, not code syntax).
const markdownHighlightStyle = HighlightStyle.define([
  // Markdown structure
  { tag: [t.heading1, t.heading2, t.heading3], color: 'var(--color-accent)', fontWeight: 'bold' },
  { tag: [t.heading4, t.heading5, t.heading6], color: 'var(--color-accent)', fontWeight: '600' },
  { tag: t.strong, color: 'var(--color-text-primary)', fontWeight: 'bold' },
  { tag: t.emphasis, color: 'var(--color-text-primary)', fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--color-info)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--color-info)' },
  { tag: t.monospace, color: 'var(--color-warning)' }, // inline `code`
  { tag: t.quote, color: 'var(--color-text-secondary)', fontStyle: 'italic' },
  // Primary, not secondary: list text is body content, and painting it a step
  // down made the thing being read dimmer than the headings around it. Matches
  // prose.css, so Live and Preview agree side by side in split mode.
  { tag: t.list, color: 'var(--color-text-primary)' },
  // Markdown marks (#, *, -, >, fence ticks) — kept subtle.
  { tag: t.processingInstruction, color: 'var(--color-text-muted)' },
  { tag: t.contentSeparator, color: 'var(--color-text-muted)' },
  // Embedded fenced-code tokens → per-theme syntax palette (semantic fallback).
  { tag: t.keyword, color: 'var(--color-syntax-keyword, var(--color-accent))' },
  { tag: [t.string, t.special(t.string)], color: 'var(--color-syntax-string, var(--color-success))' },
  { tag: [t.lineComment, t.blockComment], color: 'var(--color-syntax-comment, var(--color-text-muted))', fontStyle: 'italic' },
  { tag: [t.number, t.bool, t.atom, t.null], color: 'var(--color-syntax-constant, var(--color-warning))' },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--color-syntax-type, var(--color-info))' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--color-syntax-function, var(--color-info))' },
  { tag: [t.variableName, t.propertyName], color: 'var(--color-syntax-variable, var(--color-text-primary))' },
  { tag: t.operator, color: 'var(--color-syntax-operator, var(--color-text-secondary))' },
  { tag: t.meta, color: 'var(--color-text-muted)' },
]);

// ── Active-section tracking for the outline bar (Phase 14.3 Track 5b) ──
// Publishes the editor's top visible line to the store so OutlineBar can
// highlight the active heading. Throttled to integer-line granularity (writes
// only when the line changes), so store churn is bounded. Added only to the
// main MarkdownEditor below (not the shared builder) so embedded editors don't
// write the shared editorTopLine.
const editorTopLineTracker = EditorView.domEventHandlers({
  scroll(_event, view) {
    const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
    const line = view.state.doc.lineAt(block.from).number - 1; // 0-based
    const s = useEditorStore.getState();
    if (line !== s.editorTopLine) s.setEditorTopLine(line);
  },
});

// Caret position for the status bar. An update listener rather than a DOM
// handler because a caret moves for reasons no single event covers — typing,
// clicking, arrow keys, find-next, a transaction from the transfer bar.
//
// Writes are gated on the value actually changing: updateListener fires on
// nearly every interaction, and the status bar does not need to re-render for
// a caret that stayed put.
const cursorTracker = EditorView.updateListener.of((u) => {
  if (!u.selectionSet && !u.docChanged && !u.viewportChanged && !u.focusChanged) return;
  publishCursor(u.state);
});

function publishCursor(state: EditorState): void {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  const next = {
    line: line.number,
    col: sel.head - line.from + 1,
    selected: sel.to - sel.from,
  };
  const s = useEditorStore.getState();
  const cur = s.cursor;
  if (!cur || cur.line !== next.line || cur.col !== next.col || cur.selected !== next.selected) {
    s.setCursor(next);
  }
}

// Text that arrives from outside (a reload, a restore) is a step of its own in
// the undo history. Merged with what was typed just before or after, one Ctrl+Z
// would take back both.
const outsideChangesStandAlone = EditorState.transactionExtender.of((tr) =>
  tr.annotation(ExternalChange) ? { annotations: isolateHistory.of('full') } : null);

// How many matches the live search has in THIS document — read from
// CodeMirror's own search state, the same source the minimap ticks and the
// in-document highlights come from, so the three cannot disagree about what
// counts as a match.
//
// Gated on the panel being open, like the minimap's tick channel and for the
// same reason: getSearchQuery falls back to a selection-derived query when the
// field is absent, and counting THAT would put a number on the status bar for
// a search nobody ran.
const SEARCH_COUNT_CAP = 5000;

function countSearchMatches(state: EditorState): { count: number; capped: boolean } | null {
  try {
    if (!searchPanelOpen(state)) return null;
    const query = getSearchQuery(state);
    if (!query.search || !query.valid) return null;
    const cursor = query.getCursor(state) as Iterator<{ from: number; to: number }>;
    let n = 0;
    for (let step = cursor.next(); !step.done; step = cursor.next()) {
      if (step.value.from === step.value.to) continue; // zero-length regexp match
      if (++n >= SEARCH_COUNT_CAP) return { count: n, capped: true };
    }
    return { count: n, capped: false };
  } catch {
    return null; // fail-soft — a bad query must never break the status bar
  }
}

/** The panel's search, for the surfaces that are not this editor. */
function publishedFind(state: EditorState): LiveFind | null {
  if (!searchPanelOpen(state)) return null;
  const q = getSearchQuery(state);
  if (!q.search || !q.valid) return null;
  return {
    search: q.search,
    caseSensitive: q.caseSensitive,
    regexp: q.regexp,
    wholeWord: q.wholeWord,
    literal: q.literal,
  };
}

/** Open a new editor's panel on the search the last one held. Changing view
 *  replaces the editor, and the search used to go with it. Focus stays where it
 *  was: nobody asked to type in the panel. */
function resumeFind(view: EditorView): void {
  const find = useEditorStore.getState().liveFind;
  if (!find) return;
  const focused = document.activeElement;
  view.dispatch({ effects: setSearchQuery.of(new SearchQuery(find)) });
  openSearchPanel(view);
  const now = document.activeElement;
  if (now === focused || !(now instanceof HTMLElement) || !view.dom.contains(now)) return;
  now.blur();
  if (focused instanceof HTMLElement) focused.focus();
}

let searchCountTimer: number | null = null;
const searchCountTracker = EditorView.updateListener.of((u) => {
  let queryChanged = false;
  try {
    queryChanged = !getSearchQuery(u.startState).eq(getSearchQuery(u.state));
  } catch { /* fail-soft */ }
  const was = searchPanelOpen(u.startState);
  const is = searchPanelOpen(u.state);
  if (!u.docChanged && was === is && !queryChanged) return;
  if (was !== is || queryChanged) useEditorStore.getState().setLiveFind(publishedFind(u.state));

  // Counting walks the WHOLE document, so typing with the panel open would
  // re-walk it on every keystroke. Opening the panel or changing the query
  // deserves an immediate answer; an edit can wait a beat.
  const immediate = was !== is || queryChanged;
  if (searchCountTimer !== null) window.clearTimeout(searchCountTimer);
  const run = () => {
    searchCountTimer = null;
    useEditorStore.getState().setSearchMatches(countSearchMatches(u.view.state));
  };
  if (immediate) run();
  else searchCountTimer = window.setTimeout(run, 150);
});

// ── 2-char structure gutter (Phase 14.3 Track 5c) ──
// A left-edge glyph per line showing its markdown structural role, read from the
// lezer markdown tree that's ALREADY parsed client-side for syntax highlighting
// (zero new IPC, instant updates, fence-aware — a `#` inside a ``` fence lands
// under FencedCode, never ATXHeading, so it shows the code glyph not H1). This is
// an editor-only display affordance riding the editor's own parse; the substrate's
// canonical parser (markdown_ast, used by the outline/TOC/diagnostics) is unchanged.
// Lezer also recognizes setext headings (which markdown_ast skips) — a cosmetic
// divergence: a setext heading gets an H-glyph but won't appear in the outline.
//
// Structural typing avoids importing SyntaxNode from the transitive @lezer/common.
//
// Deliberately NOT lib/markdown-line's classifySourceLine, despite the shared
// question. This one reads the TREE, which is what makes it fence-aware; that
// one reads source text and exists for callers with no tree — the minimap lays
// out the whole document, and CodeMirror has parsed nothing off screen. Keep
// both.
interface NodeLike { readonly name: string; readonly parent: NodeLike | null; }

function classifyLine(state: EditorState, linePos: number): { text: string; cls: string } | null {
  try {
    for (let n: NodeLike | null = syntaxTree(state).resolveInner(linePos, 1) as NodeLike; n; n = n.parent) {
      const name = n.name;
      const atx = /^ATXHeading([1-6])$/.exec(name);
      if (atx) return { text: `H${atx[1]}`, cls: `h${atx[1]}` };
      const setext = /^SetextHeading([12])$/.exec(name);
      if (setext) return { text: `H${setext[1]}`, cls: `h${setext[1]}` };
      if (name === 'FencedCode' || name === 'CodeBlock') return { text: '<>', cls: 'code' };
      if (name === 'Blockquote') return { text: '">', cls: 'quote' };
      if (name === 'Table') return { text: '||', cls: 'table' };
      if (name === 'HorizontalRule') return { text: '--', cls: 'rule' };
      if (name === 'ListItem') {
        return n.parent?.name === 'OrderedList'
          ? { text: '1.', cls: 'olist' }
          : { text: '•', cls: 'ulist' };
      }
    }
  } catch { /* fail-soft — a decoration pass must never white-screen the editor */ }
  return null;
}

// Fold info for a line: the foldable range (heading section / fenced code) and
// whether it's currently folded — null when the line isn't a fold point. This lets
// the heading/code glyph double as the fold toggle, so the separate fold-gutter
// column is dropped (the point of this refinement: less left-edge width).
function foldInfoAt(state: EditorState, pos: number): { range: { from: number; to: number }; folded: boolean } | null {
  const docLine = state.doc.lineAt(pos);
  const range = foldable(state, docLine.from, docLine.to);
  if (!range) return null;
  let folded = false;
  foldedRanges(state).between(range.from, range.to, (from) => { if (from === range.from) folded = true; });
  return { range, folded };
}

class StructureMarker extends GutterMarker {
  text: string;
  cls: string;
  fold: string; // '' | 'foldable' | 'folded' — cell-level cursor/affordance
  constructor(text: string, cls: string, fold: string) {
    super();
    this.text = text;
    this.cls = cls;
    this.fold = fold;
    // elementClass lands on the gutter CELL (not the glyph span) so the whole
    // 2-char target gets the pointer cursor / hover / folded chip.
    this.elementClass = fold ? `cm-structElt-${fold}` : '';
  }
  eq(other: GutterMarker) {
    return other instanceof StructureMarker
      && other.text === this.text && other.cls === this.cls && other.fold === this.fold;
  }
  toDOM() {
    const span = document.createElement('span');
    span.textContent = this.text;
    span.className = `cm-struct cm-struct-${this.cls}`;
    return span;
  }
}

// Graphical gutter glyphs for the live-preview block widgets. A table grid and a
// flowchart-node icon stand in for the structure cell beside a RENDERED Table / mermaid
// block — those lines are collapsed into one widget, so lineMarker never sees them and
// CM's widgetMarker hook is the only path. Drawn with stroke=currentColor so the
// cm-struct-table / cm-struct-code color class themes them like the source-line glyphs.
const STRUCT_TABLE_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="2.2" y="3.4" width="11.6" height="9.2" rx="1.2"/><path d="M2.2 6.9h11.6M6.7 6.9v5.7"/></svg>';
const STRUCT_MERMAID_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="1.6" width="5" height="3.4" rx="0.8"/><rect x="1.6" y="11" width="4.6" height="3.4" rx="0.8"/><rect x="9.8" y="11" width="4.6" height="3.4" rx="0.8"/><path d="M8 5v3M3.9 8h8.2M3.9 8v3M12.1 8v3"/></svg>';

class BlockWidgetMarker extends GutterMarker {
  kind: 'table' | 'mermaid';
  constructor(kind: 'table' | 'mermaid') {
    super();
    this.kind = kind;
    // Tag the gutter CELL (not the glyph) so the whole block-height strip is a styled,
    // clickable affordance: clicking it reveals the block's raw source (see structureGutter
    // mousedown). elementClass lands on the .cm-gutterElement, matching StructureMarker.
    this.elementClass = 'cm-struct-block-edit';
  }
  eq(other: GutterMarker) { return other instanceof BlockWidgetMarker && other.kind === this.kind; }
  toDOM() {
    const span = document.createElement('span');
    // Reuse the source-glyph color classes (table → muted, code/mermaid → info) so the
    // rendered-block icon reads as the same family as the raw-source || / <> glyphs.
    span.className = `cm-struct-icon cm-struct-${this.kind === 'table' ? 'table' : 'code'}`;
    span.innerHTML = this.kind === 'table' ? STRUCT_TABLE_ICON : STRUCT_MERMAID_ICON;
    return span;
  }
}

// ── Gutter-column visibility cycle (Ctrl+L — recover horizontal space) ──
// Ctrl+L steps through a set of gutter-visibility presets — the front half tears down (all →
// progressively hide columns → ENTIRE gutter gone) and the back half builds back up (line
// numbers only → line numbers + headers → all). Each entry is the editorAttributes class
// applied to .cm-editor for that step; hiding is pure CSS (display:none on the matching
// .cm-gutter, see editorTheme) — .cm-gutters is a flex row, so a hidden column collapses and
// the content reclaims its width.
//
// A KEYBOARD toggle (not a gutter click): it works even when the gutter is fully hidden
// (nothing left to click) and there's no click-target sweet spot to hunt for. The choice is
// an app-wide persisted default (appStore.gutterVisibility, localStorage) — the field SEEDS
// from it on editor creation and cycleGutterVisibility writes the new value back, so it
// survives mode switches and app restarts.
const GUTTER_VIS_CYCLE = [
  '',                                                  // 0: all shown
  'cm-gv-hide-num',                                    // 1: hide line numbers
  'cm-gv-hide-num cm-gv-hide-lint',                    // 2: + hide lint / AST-warning column
  'cm-gv-hide-num cm-gv-hide-lint cm-gv-hide-struct',  // 3: + hide structure/headers → no gutter
  'cm-gv-hide-lint cm-gv-hide-struct',                 // 4: line numbers only (hide lint + structure)
  'cm-gv-hide-lint',                                   // 5: line numbers + headers (hide lint only)
];
const cycleGutterEffect = StateEffect.define<void>();
const gutterVisibilityField = StateField.define<number>({
  create() { return useAppStore.getState().gutterVisibility % GUTTER_VIS_CYCLE.length; },
  update(value, tr) {
    for (const e of tr.effects) if (e.is(cycleGutterEffect)) return (value + 1) % GUTTER_VIS_CYCLE.length;
    return value;
  },
  provide: (f) =>
    EditorView.editorAttributes.from(f, (v) => ({ class: GUTTER_VIS_CYCLE[v] ?? '' })),
});

// Advance the cycle: persist the new index app-wide, update this view immediately, and
// requestMeasure so CM resyncs gutter widths. Bound to Ctrl+L below.
function cycleGutterVisibility(view: EditorView): boolean {
  const cur = view.state.field(gutterVisibilityField, false) ?? 0;
  useAppStore.getState().setGutterVisibility((cur + 1) % GUTTER_VIS_CYCLE.length);
  view.dispatch({ effects: cycleGutterEffect.of(undefined) });
  view.requestMeasure();
  return true;
}

// Ctrl+L is unclaimed by the app and by CM's default keymaps (search uses Ctrl+G / F3 /
// Ctrl+F, and Ctrl+Shift+L is select-matches), so there's nothing to override. Prec.highest
// is defensive — it keeps this binding winning even if a future extension claims Ctrl+L.
const gutterToggleKeymap = Prec.highest(keymap.of([
  { key: 'Ctrl-l', run: cycleGutterVisibility, preventDefault: true },
]));

// Ctrl+K opens the file palette. Claimed HERE as well as on the window, and
// this is the binding that matters: the window listener sits at the very end
// of the bubble path, so anything inside the editor that takes the key has
// already run its command by the time it fires — and preventDefault cannot
// undo a document change. Measured: Ctrl+K was deleting to end of line even
// with the window handler preventDefaulting it. Returning true ends CM's
// dispatch for this key, whatever else had claimed it.
const paletteKeymap = Prec.highest(keymap.of([
  { key: 'Ctrl-k', run: () => { appParts().togglePalette?.(); return true; }, preventDefault: true },
]));

const structureGutter = gutter({
  class: 'cm-structure-gutter',
  lineMarker(view, line) {
    const g = classifyLine(view.state, line.from);
    if (!g) return null;
    const fi = foldInfoAt(view.state, line.from);
    const fold = fi ? (fi.folded ? 'folded' : 'foldable') : '';
    return new StructureMarker(g.text, g.cls, fold);
  },
  // Rendered Table / mermaid block widgets collapse their source lines into a single
  // widget, so lineMarker can't reach them — widgetMarker draws the graphical glyph beside
  // the rendered block (the structure gutter's table/diagram analogue of the heading
  // glyphs). TableWidget / MermaidWidget are defined later in the module; this closure runs
  // at render time, well after both bindings initialize, so the forward reference is safe.
  widgetMarker: (_view, widget) =>
    widget instanceof TableWidget ? new BlockWidgetMarker('table')
      : widget instanceof MermaidWidget ? new BlockWidgetMarker('mermaid')
        : null,
  // Click a foldable glyph (heading / fenced code) to toggle its fold — the
  // structure gutter absorbs the fold control, so basicSetup's foldGutter is off.
  domEventHandlers: {
    mousedown(view, line, event) {
      // Click a rendered block's gutter strip (table / mermaid) → reveal its raw source for
      // editing: drop a collapsed cursor on the block's first line, which makes
      // liveBlockField swap the widget back to editable text (reveal-on-cursor). Checked
      // BEFORE the fold branch so a rendered mermaid fence reveals rather than folds.
      const tgt = event.target as HTMLElement | null;
      if (tgt?.closest?.('.cm-struct-block-edit')) {
        view.dispatch({ selection: EditorSelection.cursor(line.from) });
        view.focus();
        return true;
      }
      const fi = foldInfoAt(view.state, line.from);
      if (!fi) return false;
      view.dispatch({ effects: fi.folded ? unfoldEffect.of(fi.range) : foldEffect.of(fi.range) });
      return true;
    },
  },
  // Re-render markers on edits AND on fold/unfold (folding dispatches effects with
  // no doc change, so docChanged alone would miss the folded-state restyle).
  lineMarkerChange: (update) =>
    update.docChanged ||
    update.transactions.some((tr) => tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect))),
});

// Bullet glyph that replaces a `-`/`*`/`+` list marker in live-preview.
class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement('span');
    s.textContent = '•';
    s.className = 'cm-lp-bullet';
    return s;
  }
  ignoreEvent() { return true; }
}
const bulletWidget = new BulletWidget();

// Checkbox that replaces a GFM task marker (`[ ]`/`[x]`) in live-preview. The doc
// is the source of truth: clicking dispatches a real `[ ]`↔`[x]` source edit (see
// livePreviewClicks), and the new checked state renders on the next rebuild — we
// preventDefault the native toggle. Carries its marker range as data-attrs so the
// click handler can edit the exact span (eq() includes from/to so a shifted marker
// gets fresh DOM with correct attrs).
class CheckboxWidget extends WidgetType {
  checked: boolean;
  from: number;
  to: number;
  constructor(checked: boolean, from: number, to: number) {
    super();
    this.checked = checked;
    this.from = from;
    this.to = to;
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.from === this.from && other.to === this.to;
  }
  toDOM() {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.checked;
    input.className = 'cm-lp-task';
    input.setAttribute('data-task-from', String(this.from));
    input.setAttribute('data-task-to', String(this.to));
    return input;
  }
  ignoreEvent() { return false; }
}

// Resolved local-image data URLs, keyed by `${notePath}|${src}`, so re-renders
// don't re-read + re-encode the file over IPC.
const imageDataUrlCache = new Map<string, string>();

// Inline image render for a markdown `![alt](src)` in live-preview. `data:` URLs
// load directly; local/relative paths are resolved + read to a data URL by the
// read_image_data_url command (the webview can't load local files); remote
// ones go through lib/remote-images, which may have them wait for a click. On any failure it degrades
// to an alt-text placeholder, never a broken-image icon.
class ImageWidget extends WidgetType {
  url: string;
  alt: string;
  constructor(url: string, alt: string) { super(); this.url = url; this.alt = alt; }
  eq(other: ImageWidget) { return other.url === this.url && other.alt === this.alt; }
  /** An image is ONE source line, so CodeMirror's line-count fallback reads it
   *  as a single line tall where it renders hundreds of pixels — the largest
   *  single height error a document can carry. Reported once measured. */
  get key() { return `img|${this.url}`; }
  get estimatedHeight() { return imageBlocked(this.url) ? -1 : knownWidgetHeight(this.key) ?? -1; }
  toDOM(view: EditorView) {
    // STABLE ROOT, swapped children — never replace this element itself.
    // CodeMirror's DOMObserver ignores a mutation whose target resolves to a
    // widget (readMutation: `if (!tile || tile.isWidget()) return null`), but
    // replacing the widget's own node makes the mutation target the LINE, which
    // it then reconciles by reading the DOM back — deleting the source text the
    // widget stood for. Measured: a click that swapped this element for the
    // <img> deleted the `![alt](src)` line out of the buffer and left the tab
    // dirty. Every state this widget can be in is a child of this span.
    const wrap = document.createElement('span');
    wrap.className = 'cm-lp-img-wrap';
    const img = document.createElement('img');
    img.className = 'cm-lp-img';
    img.alt = this.alt;
    img.title = this.alt || this.url;
    const fallback = (err?: unknown) => {
      const span = document.createElement('span');
      span.className = 'cm-lp-img-fallback';
      const name = objectTypeFor(this.url) ? `🖼 ${this.alt || this.url}` : `![${this.alt}](${this.url})`;
      span.textContent = err ? `${name} — ${err instanceof Error ? err.message : String(err)}` : name;
      wrap.replaceChildren(span);
    };
    img.onerror = () => fallback();
    // Decoding is async, so the height at mount is zero and the real one
    // arrives later. Nothing re-measures on its own — the same gap mermaid had
    // — so the height map keeps the placeholder height and the gutter,
    // scrollbar and minimap all stay wrong until an unrelated edit forces a
    // re-measure. Bank it for every later mount at the same time.
    img.onload = () => {
      view.requestMeasure({
        read: () => img.getBoundingClientRect().height,
        write: (h: number) => {
          recordWidgetHeight(this.key, h);
          // Banked is not published — see announceLayoutFacts. Without this
          // the minimap keeps drawing this image as the ONE SOURCE LINE it is
          // written on, and every tick below it sits at the wrong height.
          announceLayoutFacts(view);
        },
      });
    };
    const load = () => {
      if (isRemoteImage(this.url) || /^data:/i.test(this.url)) {
        img.src = imageSource(this.url);
      } else {
        const base = useEditorStore.getState().activeTabPath ?? '';
        const key = `${base}|${this.url}`;
        const cached = imageDataUrlCache.get(key);
        if (cached) {
          img.src = cached;
        } else {
          invoke<string>('read_image_data_url', { baseFile: base, src: decodeAddress(this.url) })
            .then((dataUrl) => { imageDataUrlCache.set(key, dataUrl); img.src = dataUrl; })
            .catch((e) => fallback(e));
        }
      }
    };
    // With web pictures off, one is not fetched until the reader asks for it —
    // see lib/remote-images. The placeholder replaces itself with the <img>, so
    // the onload measurement above still runs and the height map learns the
    // real height exactly as it did before; it just learns it later.
    if (imageBlocked(this.url)) {
      const gate = document.createElement('button');
      gate.type = 'button';
      gate.className = 'cm-lp-img-gate';
      gate.textContent = `🖼 Load image from ${imageHost(this.url)}`;
      gate.title = this.url;
      gate.onclick = (e) => {
        e.preventDefault();
        approveRemoteImage(this.url);
        wrap.replaceChildren(img);
        load();
      };
      wrap.appendChild(gate);
      return wrap;
    }
    wrap.appendChild(img);
    load();
    return wrap;
  }
  ignoreEvent() { return true; }
}

/** Sound that goes on while its line is out of sight. The editor only keeps what
 *  is near the screen, and a recording is what one listens to while writing
 *  further down. Given back when its line returns, and stopped when the line or
 *  the document goes. */
const stillSounding = ViewPlugin.fromClass(class {
  away = new Map<string, Embed>();
  view: EditorView;
  closed = false;
  constructor(view: EditorView) { this.view = view; }
  leave(url: string, embed: Embed) {
    if (this.closed || !embed.sounding() || !this.view.state.doc.toString().includes(url)) { embed.destroy(); return; }
    this.away.get(url)?.destroy();
    this.away.set(url, embed);
  }
  back(url: string): Embed | undefined {
    const embed = this.away.get(url);
    this.away.delete(url);
    return embed;
  }
  update(u: ViewUpdate) {
    if (!u.docChanged || this.away.size === 0) return;
    const text = u.state.doc.toString();
    for (const [url, embed] of this.away) {
      if (!text.includes(url)) { embed.destroy(); this.away.delete(url); }
    }
  }
  destroy() {
    this.closed = true;
    for (const embed of this.away.values()) embed.destroy();
  }
});

const embeds = new WeakMap<HTMLElement, { embed: Embed; view: EditorView; file: string | null }>();

/** Audio, video or a PDF in the document (lib/object-embed). */
class EmbedWidget extends WidgetType {
  url: string;
  alt: string;
  constructor(url: string, alt: string) { super(); this.url = url; this.alt = alt; }
  eq(other: EmbedWidget) { return other.url === this.url && other.alt === this.alt; }
  get key() { return `object|${this.url}`; }
  get estimatedHeight() { return knownWidgetHeight(this.key) ?? -1; }
  toDOM(view: EditorView) {
    // A stable root, for the reason ImageWidget gives.
    const wrap = document.createElement('span');
    wrap.className = 'cm-lp-embed';
    if (/^https?:/i.test(this.url)) {
      const gate = document.createElement('button');
      gate.type = 'button';
      gate.className = 'cm-lp-img-gate';
      gate.textContent = `▶ Open ${this.alt || basename(this.url)} on ${imageHost(this.url)}`;
      gate.title = this.url;
      gate.onclick = (e) => { e.preventDefault(); void openExternal(this.url); };
      wrap.append(gate);
      return wrap;
    }
    const file = useEditorStore.getState().activeTabPath;
    const embed = view.plugin(stillSounding)?.back(this.url)
      ?? embedObject(this.url, this.alt, file ?? '', {
        height: knownWidgetHeight(this.key),
        onSized: () => view.requestMeasure({
          read: () => wrap.getBoundingClientRect().height,
          write: (h: number) => {
            recordWidgetHeight(this.key, h);
            announceLayoutFacts(view);
          },
        }),
      });
    embeds.set(wrap, { embed, view, file });
    wrap.append(embed.dom);
    return wrap;
  }
  destroy(dom: HTMLElement) {
    const here = embeds.get(dom);
    if (!here) return;
    embeds.delete(dom);
    const plugin = here.view.plugin(stillSounding);
    // Another document may have taken this one's place in the same editor.
    if (plugin && here.file === useEditorStore.getState().activeTabPath) plugin.leave(this.url, here.embed);
    else here.embed.destroy();
  }
  ignoreEvent() { return true; }
}

// ── Live-preview editing (Phase 14.3 Track 5d) ──
// Obsidian-style inline render WHILE editing: markdown marks are hidden and the
// content is styled (headings sized, bold/italic/strike, inline code), with the
// raw syntax REVEALED on the line(s) the selection touches so you can edit it.
// Built on the editor's already-running lezer tree (no IPC, no reparse) — an
// editor-only display layer; every substrate consumer stays on markdown_ast.
// Active only in Live mode (the plugin is absent from the extension set otherwise).
//
// Design notes (from the ntt-architect crosscut):
//  - Whole-LINE reveal (predictable, less jumpy than Obsidian's per-token reveal).
//  - atomicRanges over the hidden spans so the caret doesn't get stuck / vanish
//    navigating non-active rendered lines (whole-line reveal only frees the active line).
//  - Decorations collected then Decoration.set(_, /*sort*/ true) — overlapping
//    replace+mark per construct can't be added to a RangeSetBuilder in tree order.
//  - YAML frontmatter is excluded from decoration (liveBodyBounds).
//  - v1 heading styling is height-neutral (weight + modest font-size the 1.6
//    line-height absorbs) to avoid viewport measure-staleness on fast scroll.

// Editable-body bounds: exclude YAML frontmatter (top) so live-preview never
// decorates it.
// Char offsets in the doc string ARE CodeMirror positions.
function liveBodyBounds(state: EditorState): { from: number; to: number } {
  const text = state.doc.toString();
  let from = 0;
  if (text.startsWith('---\n') || text.startsWith('---\r\n')) {
    const close = text.indexOf('\n---', 3);
    if (close !== -1) {
      const nl = text.indexOf('\n', close + 1);
      from = nl === -1 ? text.length : nl + 1;
    }
  }
  return { from, to: state.doc.length };
}

// Reveal-on-collapsed-cursor: the set of line numbers a caret sits on (collapsed ranges
// only — a non-empty selection reveals nothing, keeping rendered text stable under the
// highlight). Shared by the inline (buildLivePreview) and block (buildBlockDecorations)
// layers so the two render passes can't drift on what "revealed" means.
function computeRevealedLines(state: EditorState): Set<number> {
  const revealed = new Set<number>();
  for (const r of state.selection.ranges) {
    if (r.empty) revealed.add(state.doc.lineAt(r.head).number);
  }
  return revealed;
}

// True if any revealed line falls within the line span [from, to]. Single-line callers
// pass from === to (the old lineRevealed); block callers pass the construct's full span.
function rangeRevealed(revealed: Set<number>, state: EditorState, from: number, to: number): boolean {
  const a = state.doc.lineAt(from).number;
  const b = state.doc.lineAt(Math.max(from, to - 1)).number;
  for (const ln of revealed) if (ln >= a && ln <= b) return true;
  return false;
}

// Open a wikilink's target note in the editor via the shared resolver (non-hook
// path — a CM plugin can't use React hooks).
async function openWikilink(target: string): Promise<void> {
  const file = await resolveWikilinkFile(target);
  if (file) await openFileByPath(file.path);
}

function buildLivePreview(view: EditorView): { decorations: DecorationSet; atoms: DecorationSet } {
  const hide: Range<Decoration>[] = [];
  const style: Range<Decoration>[] = [];
  const wikiSpans: { from: number; to: number }[] = [];
  try {
    const { state } = view;
    const { from: bodyFrom, to: bodyTo } = liveBodyBounds(state);
    // Only a COLLAPSED cursor reveals its line (click into a line to edit its raw
    // source). A non-empty selection reveals NOTHING — the text stays rendered and
    // stable so the selection highlight overlays it cleanly. Revealing every line a
    // selection spans reflowed the text mid-drag and desynced the highlight (the
    // "partial multi-line selection from within a block doesn't overlay" symptom).
    const revealed = computeRevealedLines(state);
    const lineRevealed = (pos: number) => rangeRevealed(revealed, state, pos, pos);

    // Pass 1 — wikilinks. `[[..]]` is plain text to the markdown parser (no lezer
    // node), so detect by regex over the visible body. Record source spans so the
    // Link handler can skip any markdown-link artifact lezer parsed inside one.
    for (const vr of view.visibleRanges) {
      const from = Math.max(vr.from, bodyFrom);
      const to = Math.min(vr.to, bodyTo);
      if (from >= to) continue;
      const slice = state.doc.sliceString(from, to);
      const re = wikilinkRe();
      let m: RegExpExecArray | null;
      while ((m = re.exec(slice)) !== null) {
        const mFrom = from + m.index;
        const mTo = mFrom + m[0].length;
        wikiSpans.push({ from: mFrom, to: mTo });
        if (lineRevealed(mFrom)) continue;
        const target = m[1].trim();
        const dispFrom = m[2] !== undefined ? mFrom + 2 + m[1].length + 1 : mFrom + 2;
        const dispTo = mTo - 2;
        if (dispTo <= dispFrom) continue;
        hide.push(Decoration.replace({}).range(mFrom, dispFrom)); // '[[' or '[[target|'
        hide.push(Decoration.replace({}).range(dispTo, mTo));     // ']]'
        style.push(Decoration.mark({ class: 'cm-lp-wikilink', attributes: { 'data-wiki': target, title: target } }).range(dispFrom, dispTo));
      }
    }
    const inWiki = (from: number, to: number) => wikiSpans.some((w) => from < w.to && to > w.from);

    // Pass 2 — markdown constructs from the lezer tree.
    const tree = syntaxTree(state);
    for (const vr of view.visibleRanges) {
      const from = Math.max(vr.from, bodyFrom);
      const to = Math.min(vr.to, bodyTo);
      if (from >= to) continue;
      tree.iterate({
        from,
        to,
        enter: (node) => {
          const name = node.name;
          // Tables and fenced code are rendered (or left as source) by the BLOCK
          // layer (liveBlockField) — prune their subtrees here so the inline pass
          // never emits marks inside a block-replaced region (overlap → RangeSet
          // throw) and never decorates raw table/code source on reveal.
          if (name === 'Table' || name === 'FencedCode') return false;
          const reveal = lineRevealed(node.from);
          const atx = /^ATXHeading([1-6])$/.exec(name);
          if (atx) {
            // Size the WHOLE line (line decoration) — CodeMirror measures line-level
            // height correctly, so gutter + selection stay aligned (an inline mark
            // font-size did not). Color/weight also come from markdownHighlightStyle.
            style.push(Decoration.line({ class: `cm-lp-hline${atx[1]}` }).range(state.doc.lineAt(node.from).from));
            if (!reveal) {
              const mark = node.node.getChild('HeaderMark');
              if (mark) {
                let end = mark.to;
                if (state.doc.sliceString(end, end + 1) === ' ') end += 1; // eat the space after #
                if (end > mark.from) hide.push(Decoration.replace({}).range(mark.from, end));
              }
            }
            return;
          }
          if (name === 'StrongEmphasis' || name === 'Emphasis' || name === 'Strikethrough') {
            const cls = name === 'StrongEmphasis' ? 'cm-lp-strong' : name === 'Emphasis' ? 'cm-lp-em' : 'cm-lp-strike';
            style.push(Decoration.mark({ class: cls }).range(node.from, node.to));
            if (!reveal) {
              const markName = name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
              for (const mk of node.node.getChildren(markName)) {
                if (mk.to > mk.from) hide.push(Decoration.replace({}).range(mk.from, mk.to));
              }
            }
            return;
          }
          if (name === 'InlineCode') {
            style.push(Decoration.mark({ class: 'cm-lp-code' }).range(node.from, node.to));
            if (!reveal) {
              for (const mk of node.node.getChildren('CodeMark')) {
                if (mk.to > mk.from) hide.push(Decoration.replace({}).range(mk.from, mk.to));
              }
            }
            return;
          }
          if (name === 'ListItem') {
            // Render a `-`/`*`/`+` bullet marker as a • glyph; an ordered `1.`
            // keeps its source text but gets marked so it can be styled like the
            // bullet. Leading indent is untouched, so nesting is preserved.
            // Descend into the item's content.
            const listMark = node.node.getChild('ListMark');
            if (listMark) {
              // Hanging indent for WRAPPED lines. lineWrapping is on, so without
              // this a long item's continuation returns to the left margin
              // instead of sitting under the item's own text — the same fault
              // list-inside had in the preview. The editor font is monospace, so
              // `ch` puts the wrap exactly on the text column: leading indent,
              // plus the marker, plus the space after it. A task item lands on
              // the same number because its checkbox is sized to occupy exactly
              // the 2ch its hidden `- ` did.
              //
              // Applied in reveal mode too. The columns are identical either
              // way, and an indent that appeared and vanished as the caret
              // crossed the line would be worse than one that is a shade off.
              //
              // The number comes from lib/markdown-line rather than from the
              // parse tree, because the MINIMAP has to arrive at the same one
              // to measure these lines correctly and cannot see decorations —
              // it lays out the whole document, including everything off
              // screen, where no decoration exists. Two derivations of one
              // number is how they would drift.
              const line = state.doc.lineAt(listMark.from);
              const hang = classifySourceLine(line.text).hangCh;
              if (hang > 0) {
                style.push(
                  Decoration.line({
                    class: 'cm-lp-hang',
                    attributes: { style: `--hang:${hang}ch` },
                  }).range(line.from),
                );
              }
            }
            if (!reveal) {
              const mk = listMark;
              if (node.node.getChild('Task')) {
                // Task item: hide the `- ` marker entirely — the checkbox (rendered
                // on the Task node) stands in for it, so no bullet glyph.
                if (mk) {
                  let end = mk.to;
                  if (state.doc.sliceString(end, end + 1) === ' ') end += 1;
                  hide.push(Decoration.replace({}).range(mk.from, end));
                }
              } else if (mk) {
                const raw = state.doc.sliceString(mk.from, mk.to);
                if (/^[-*+]$/.test(raw)) {
                  hide.push(Decoration.replace({ widget: bulletWidget }).range(mk.from, mk.to));
                } else if (/^\d+[.)]$/.test(raw)) {
                  // There is nothing to substitute for an ordered marker, but
                  // left alone it falls through to t.processingInstruction with
                  // the other syntax marks and paints MUTED — the dimmest thing
                  // in the document. Mark it so it reads like the bullet does.
                  style.push(Decoration.mark({ class: 'cm-lp-olmark' }).range(mk.from, mk.to));
                }
              }
            }
            return;
          }
          if (name === 'Task') {
            // GFM task list: replace the `[ ]`/`[x]` marker with a checkbox. Descend
            // (return, not return false) so inline marks inside the task text render.
            if (!reveal) {
              const tm = node.node.getChild('TaskMarker');
              if (tm) {
                const checked = /\[[xX]\]/.test(state.doc.sliceString(tm.from, tm.to));
                hide.push(Decoration.replace({ widget: new CheckboxWidget(checked, tm.from, tm.to) }).range(tm.from, tm.to));
              }
            }
            return;
          }
          if (name === 'Image') {
            // Replace `![alt](src)` with an inline image widget. Skipped on the
            // active line (reveal raw to edit). Local paths resolve via the backend.
            if (!reveal) {
              const text = state.doc.sliceString(node.from, node.to);
              const im = /^!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))/.exec(text);
              const url = im?.[2] ?? im?.[3];
              if (im && url) {
                const widget = embeddable(url) ? new EmbedWidget(url, im[1]) : new ImageWidget(url, im[1]);
                hide.push(Decoration.replace({ widget }).range(node.from, node.to));
              }
            }
            return;
          }
          if (name === 'Link') {
            if (reveal || inWiki(node.from, node.to)) return;
            const marks = node.node.getChildren('LinkMark'); // [  ]  (  )
            if (marks.length >= 2) {
              const openB = marks[0], closeB = marks[1];
              const url = node.node.getChild('URL');
              const href = url ? state.doc.sliceString(url.from, url.to) : '';
              if (openB.to > openB.from) hide.push(Decoration.replace({}).range(openB.from, openB.to)); // '['
              if (node.to > closeB.from) hide.push(Decoration.replace({}).range(closeB.from, node.to)); // '](url)'
              if (closeB.from > openB.to) {
                style.push(Decoration.mark({ class: 'cm-lp-link', attributes: { 'data-href': href, title: href } }).range(openB.to, closeB.from));
              }
            }
            return;
          }
          if (name === 'Blockquote') {
            const startLine = state.doc.lineAt(node.from).number;
            const endLine = state.doc.lineAt(Math.max(node.from, node.to - 1)).number;
            for (let ln = startLine; ln <= endLine; ln++) {
              style.push(Decoration.line({ class: 'cm-lp-quote' }).range(state.doc.line(ln).from));
            }
            for (const qm of node.node.getChildren('QuoteMark')) {
              if (revealed.has(state.doc.lineAt(qm.from).number)) continue;
              let end = qm.to;
              if (state.doc.sliceString(end, end + 1) === ' ') end += 1;
              hide.push(Decoration.replace({}).range(qm.from, end));
            }
            return;
          }
          if (name === 'HorizontalRule') {
            style.push(Decoration.line({ class: 'cm-lp-hr' }).range(state.doc.lineAt(node.from).from));
            if (!reveal && node.to > node.from) hide.push(Decoration.replace({}).range(node.from, node.to));
            return;
          }
        },
      });
    }
  } catch { /* fail-soft — never white-screen the editor */ }
  return {
    decorations: Decoration.set(hide.concat(style), true),
    atoms: Decoration.set(hide, true),
  };
}

const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atoms: DecorationSet;
    constructor(view: EditorView) {
      const b = buildLivePreview(view);
      this.decorations = b.decorations;
      this.atoms = b.atoms;
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged) {
        const b = buildLivePreview(u.view);
        this.decorations = b.decorations;
        this.atoms = b.atoms;
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    // Hidden mark spans are atomic so the caret skips them instead of getting
    // stuck / going invisible on non-active rendered lines.
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atoms ?? Decoration.none),
  },
);

// Click a rendered link / wikilink to open it. Only the CONCEALED form carries the
// data attribute (revealed raw text on the active line stays plain editable text),
// so this never fires while editing the source. External http(s) → OS browser;
// wikilink → resolve + open the note in the editor.
const livePreviewClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = event.target as HTMLElement | null;
    // Task checkbox: toggle `[ ]`↔`[x]` in the SOURCE (the doc is the source of
    // truth). Recompute the marker text from the live doc at click time, and
    // preventDefault the native toggle — the new state renders on the next rebuild.
    const cb = target?.closest?.('.cm-lp-task') as HTMLElement | null;
    if (cb) {
      const from = Number(cb.getAttribute('data-task-from'));
      const to = Number(cb.getAttribute('data-task-to'));
      if (Number.isFinite(from) && Number.isFinite(to) && to > from) {
        const cur = view.state.doc.sliceString(from, to);
        const next = /\[[xX]\]/.test(cur) ? '[ ]' : '[x]';
        view.dispatch({ changes: { from, to, insert: next } });
        event.preventDefault();
        return true;
      }
    }
    const el = target?.closest?.('.cm-lp-link, .cm-lp-wikilink') as HTMLElement | null;
    if (!el) return false;
    const wiki = el.getAttribute('data-wiki');
    if (wiki) { void openWikilink(wiki); event.preventDefault(); return true; }
    const href = el.getAttribute('data-href');
    if (href && /^https?:\/\//i.test(href)) { void openExternal(href); event.preventDefault(); return true; }
    return false; // relative/other hrefs: fall through to normal caret placement (edit)
  },
});

// ── Live-preview BLOCK layer (Track 5e) ──
// Multi-line constructs (tables, mermaid fences) render as block widgets. CM6 forbids
// ViewPlugins from providing block decorations ("Block decorations may not be specified
// via plugins") — so this is a StateField rather than a ViewPlugin. It scans
// the WHOLE body (a field has no viewport); enumeration is cheap because the expensive
// mermaid render is deferred into the widget's toDOM (CM only calls toDOM for on-screen
// widgets). Block ranges are line-snapped and are NOT added to atomicRanges (block
// widgets are already non-navigable). The inline pass prunes Table/FencedCode so the two
// layers never overlap.

// Set while an in-place cell / node-label edit is open. `liveBlockField` checks it and
// skips rebuilds, so a concurrent transaction (autosave, theme change, a host-set
// selection) can't destroy the widget — and thus silently discard the edit — mid-edit.
// Cleared right BEFORE the commit dispatch so the commit itself re-renders. (Crosscut
// BLOCKER fix; shared by the table and mermaid editors.)
let blockEditActive = false;

// Renders a GFM markdown table as an HTML <table>. Source parsed here (no deps): rows by
// line, cells by unescaped `|`, column alignment from the delimiter row. **Double-click a
// cell to edit its text** — commit does a SURGICAL replace of just that cell's source span
// (markdown stays canonical; the author's whitespace/alignment is preserved), Escape
// reverts. The doc edit drives the re-render through liveBlockField (never manual).
class TableWidget extends WidgetType {
  src: string;
  from: number;
  to: number;
  constructor(src: string, from: number, to: number) { super(); this.src = src; this.from = from; this.to = to; }
  // from/to in eq() so a position shift (edit above the table) yields a fresh widget with the
  // correct write-back range; the table re-mount is cheap (pure DOM, no async).
  eq(other: TableWidget) { return other.src === this.src && other.from === this.from && other.to === this.to; }
  /** Keyed on SRC alone, not the position: an edit above the table yields a
   *  fresh widget with a new from/to but the same rendered height, and that
   *  height should carry over rather than being relearned. */
  get key() { return `table|${this.src}`; }
  get estimatedHeight() { return knownWidgetHeight(this.key) ?? -1; }
  toDOM(view: EditorView) {
    // The widget ROOT is the scroll wrapper — the table inside it sizes to its
    // own content, which is the only way a wide table has anything to scroll.
    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-table-scroll';
    const table = document.createElement('table');
    table.className = 'cm-lp-table';
    wrap.appendChild(table);
    try {
      const splitCells = (line: string): string[] => {
        const cells: string[] = [];
        let cur = '';
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '\\' && i + 1 < line.length) { cur += ch + line[i + 1]; i++; continue; } // keep escapes intact
          if (ch === '|') { cells.push(cur); cur = ''; continue; }
          cur += ch;
        }
        cells.push(cur);
        if (cells.length && cells[0].trim() === '') cells.shift();              // drop leading outer-pipe empty
        if (cells.length && cells[cells.length - 1].trim() === '') cells.pop(); // drop trailing outer-pipe empty
        return cells.map((c) => c.trim().replace(/\\\|/g, '|'));
      };
      const lines = this.src.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
      if (lines.length < 2) { table.textContent = this.src; return wrap; }      // not a real table — show source
      const header = splitCells(lines[0]);
      const aligns = splitCells(lines[1]).map((d) => {
        const l = d.startsWith(':'), r = d.endsWith(':');
        return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
      });
      const ncol = header.length;

      // displayRow: 0 = header; 1.. = body rows (delimiter skipped) — matches locateTableCell.
      const wireCell = (cell: HTMLElement, displayRow: number, col: number) => {
        let original = '';
        let cancelled = false;
        cell.addEventListener('dblclick', () => {
          if (cell.isContentEditable) return;
          original = cell.textContent ?? '';
          cancelled = false;
          cell.contentEditable = 'true';
          cell.classList.add('cm-lp-cell-editing');
          blockEditActive = true; // suppress liveBlockField rebuilds while this edit is open
          cell.focus();
          const r = document.createRange();
          r.selectNodeContents(cell);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(r);
        });
        cell.addEventListener('keydown', (e) => {
          if (!cell.isContentEditable) return;
          e.stopPropagation(); // keep CM keymaps / autocomplete out while typing
          if (e.key === 'Enter') { e.preventDefault(); cell.blur(); }
          else if (e.key === 'Escape') { e.preventDefault(); cancelled = true; cell.blur(); }
        });
        cell.addEventListener('blur', () => {
          if (!cell.isContentEditable) return;
          cell.contentEditable = 'false';
          cell.classList.remove('cm-lp-cell-editing');
          blockEditActive = false; // clear BEFORE dispatch so the commit re-renders
          if (cancelled) { cell.textContent = original; cancelled = false; return; }
          const span = locateTableCell(this.src, displayRow, col);
          if (!span) { cell.textContent = original; return; }                              // can't locate → abort
          if (view.state.doc.sliceString(this.from, this.to) !== this.src) { cell.textContent = original; return; } // raced
          const next = escapeCell(cell.textContent ?? '');
          const docFrom = this.from + span.from, docTo = this.from + span.to;
          if (view.state.doc.sliceString(docFrom, docTo) === next) return;                 // unchanged
          view.dispatch({ changes: { from: docFrom, to: docTo, insert: next } });
        });
      };

      const mkRow = (cells: string[], tag: 'th' | 'td', displayRow: number) => {
        const tr = document.createElement('tr');
        for (let c = 0; c < ncol; c++) { // pad/truncate ragged rows to header width
          const cell = document.createElement(tag);
          cell.textContent = cells[c] ?? '';
          if (aligns[c]) cell.style.textAlign = aligns[c];
          wireCell(cell, displayRow, c);
          tr.appendChild(cell);
        }
        return tr;
      };
      const thead = document.createElement('thead');
      thead.appendChild(mkRow(header, 'th', 0));
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      for (let i = 2; i < lines.length; i++) tbody.appendChild(mkRow(splitCells(lines[i]), 'td', i - 1));
      table.appendChild(tbody);
    } catch {
      table.textContent = this.src; // fail-soft — show source rather than a broken render
    }
    // Built synchronously, so the height is final here — but CM has not laid it
    // out yet, so the read has to wait for the measure phase. Banked so every
    // OTHER instance of this table in the document, and every later mount of
    // this one, reports a real height before it is ever built.
    view.requestMeasure({
      read: () => wrap.getBoundingClientRect().height,
      write: (h: number) => recordWidgetHeight(this.key, h),
    });
    return wrap;
  }
  ignoreEvent() { return true; }
}

// The mermaid cache, render queue, and theme bucketing now live in
// src/lib/mermaid-render.ts — one shared path for the live widget, the Preview
// renderer, and the expand overlay, so all three key the same cache and take
// turns on mermaid's single global renderer. That module carries no static
// mermaid import, which is what makes it safe to import from here.

// Per-diagram zoom, keyed the SAME way as the SVG cache so the two line up.
// It has to live outside the widget: CM keeps widget DOM only for the rendered
// viewport, so scrolling a diagram far out of view and back destroys and
// rebuilds it — as does editing the fence, switching light/dark, and the
// gutter-click reveal round-trip. Without this, zoom would silently reset on
// all four. Entries exist only while zoomed (see the onChange below).
const mermaidZoomState = new Map<string, PanZoomState>();

// Widget root → its pan/zoom detach. A WeakMap so a destroyed widget's entry
// goes with it; MermaidWidget.destroy is what actually calls the detach.
const mermaidDetach = new WeakMap<HTMLElement, () => void>();

const MERMAID_RESET_ICON =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';

const MERMAID_EXPAND_ICON =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>';

/** Control-cluster button. `mousedown` is suppressed because a real button
 *  inside the content DOM natively blurs .cm-content — the caret would vanish
 *  on every click. The click still fires. */
function mkMermaidButton(cls: string, icon: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = `cm-lp-mermaid-btn ${cls}`.trim();
  b.innerHTML = icon;
  b.title = title;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onClick(); });
  return b;
}

// Pre-warm the lazy mermaid chunk once we know the open doc contains a diagram, so the first
// MermaidWidget render doesn't pay the ~550KB `import('mermaid')` cost inline — the widget's
// own import() then resolves the already-cached module (or joins the in-flight load). Idempotent
// and fire-and-forget; the import() promise is cached so this never double-fetches. Started on
// idle so it doesn't compete with the editor's first paint.
const MERMAID_FENCE_RE = /(^|\n)\s{0,3}(```|~~~)[^\n]*\bmermaid\b/i;
let mermaidWarmed = false;
function warmMermaidChunk() {
  if (mermaidWarmed) return;
  mermaidWarmed = true;
  const fire = () => { void import('mermaid').catch(() => { mermaidWarmed = false; }); };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fire, { timeout: 1500 });
  else fire();
}

// Renders a ```mermaid fence inline (read-only). mermaid is loaded via a DYNAMIC import
// inside toDOM so Vite emits it as a separate async chunk — it must NOT enter the editor's
// static graph (the editor opens on every file). toDOM returns the container synchronously
// (with a "Rendering…" placeholder) and fills it when the import + render resolve.
class MermaidWidget extends WidgetType {
  code: string;
  mermaidTheme: 'default' | 'dark'; // collapsed bucket — 12 app themes map to mermaid's binary axis
  constructor(code: string, theme: string) { super(); this.code = code; this.mermaidTheme = pickMermaidTheme(theme); }
  // eq + cache on the BUCKET, not the raw theme: a same-mode theme switch yields an identical
  // SVG, so it should reuse the DOM / cache rather than force a redundant re-render.
  eq(other: MermaidWidget) { return other.code === this.code && other.mermaidTheme === this.mermaidTheme; }
  /** What CodeMirror uses for this block until the widget is built and measured
   *  — and CM only builds DOM near the viewport, so for most of a document this
   *  IS the height. Answered only from a rendered fact; -1 means "unknown", the
   *  WidgetType default, which leaves CM on its own model rather than on a
   *  guess of ours that could be wrong by hundreds of pixels in either
   *  direction. The prewarm converts unknowns into facts in the background. */
  get estimatedHeight() { return knownMermaidHeight(this.mermaidTheme, this.code) ?? -1; }
  toDOM(view: EditorView) {
    // Outer wrapper is what CM measures — it carries the vertical spacing as padding so
    // the height map (and thus the gutters) counts it (see .cm-lp-mermaid-wrap). The inner
    // panel holds the rendered SVG / placeholder / error and stays margin-free.
    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-mermaid-wrap';
    const panel = document.createElement('div');
    panel.className = 'cm-lp-mermaid';
    const layer = document.createElement('div');
    layer.className = 'cm-lp-mermaid-layer';
    panel.appendChild(layer);
    wrap.appendChild(panel);

    const bucket = this.mermaidTheme;
    const code = this.code;
    const key = mermaidCacheKey(bucket, code);

    let handle: PanZoomHandle | null = null;
    const controls = document.createElement('div');
    controls.className = 'cm-lp-mermaid-controls';
    controls.appendChild(
      mkMermaidButton('cm-lp-mermaid-reset', MERMAID_RESET_ICON, 'Reset zoom', () => handle?.reset()),
    );
    controls.appendChild(
      mkMermaidButton('', MERMAID_EXPAND_ICON, 'Expand diagram', () => {
        useAppStore.getState().setExpandedDiagram({ code, mermaidTheme: bucket });
      }),
    );
    panel.appendChild(controls);

    // Attaches only once the SVG is in the layer — bounds measured before that
    // would be a placeholder text node's. Fail-soft: toDOM runs inside CM's view
    // update, OUTSIDE the try/catch that guards decoration building, so a throw
    // here would break the editor's render rather than one diagram.
    const wire = () => {
      try {
        handle = attachPanZoom(panel, layer, {
          initial: mermaidZoomState.get(key),
          onChange: (st) => {
            if (st.scale > 1) mermaidZoomState.set(key, st);
            else mermaidZoomState.delete(key);
            panel.classList.toggle('cm-lp-mermaid-zoomed', st.scale > 1);
          },
        });
        panel.classList.toggle('cm-lp-mermaid-zoomed', (mermaidZoomState.get(key)?.scale ?? 1) > 1);
        mermaidDetach.set(wrap, handle.detach);
      } catch { /* degrade to a plain static diagram */ }
    };

    // The read phase is where the true height becomes knowable, so it is
    // banked for estimatedHeight: every later mount of this diagram, on-screen
    // or not, then starts from a fact. Announced when it is news, because the
    // minimap folds its own layout from the same fact and hears nothing
    // otherwise. The rebuild that follows keeps this DOM (eq), so it cannot
    // come back round here.
    const bankHeight = () => view.requestMeasure({
      read: () => wrap.getBoundingClientRect().height,
      write: (h: number) => { if (recordMermaidHeight(bucket, code, h)) announceLayoutFacts(view); },
    });

    const cached = getCachedMermaidSvg(bucket, code);
    // Banked on this path too. The prewarm renders most diagrams before they
    // are ever built, and what it knows is the SVG's own height, not the height
    // it takes once scaled to this pane.
    if (cached) { layer.innerHTML = cached; wire(); bankHeight(); return wrap; }
    layer.textContent = 'Rendering diagram…'; // placeholder until the queued render resolves
    // Queued behind any in-flight render so mermaid's single global renderer is
    // never driven concurrently; the queue survives a failure here.
    queueMermaidRender(bucket, code)
      .then((svg) => {
        layer.innerHTML = svg;
        wire();
        // The SVG lands AFTER CodeMirror measured this widget, so the height
        // map still holds the placeholder's height — a couple of lines instead
        // of a diagram. Nothing re-measures on its own, so everything derived
        // from the height map stays wrong until an unrelated edit or resize
        // happens to force it: the gutter, the scrollbar, and the minimap,
        // which has no geometry change to react to. Tables need none of this
        // because they build synchronously and are already the right height
        // when CM first measures them.
        bankHeight();
      })
      .catch((err: unknown) => {
        // Replaces the whole panel, so a failed diagram carries no controls and
        // nothing to zoom.
        panel.className = 'cm-lp-mermaid-error';
        panel.textContent = `Mermaid error: ${err instanceof Error ? err.message : String(err)}`;
      });
    return wrap;
  }
  destroy(dom: HTMLElement) {
    const detach = mermaidDetach.get(dom);
    if (!detach) return;
    mermaidDetach.delete(dom);
    try { detach(); } catch { /* teardown must never throw into CM */ }
  }
  ignoreEvent() { return true; }
}

// Whole-body scan for block constructs (Table + mermaid fences).
// Reveal-on-collapsed-cursor: a cursor anywhere in the block shows raw source instead.
function buildBlockDecorations(state: EditorState): DecorationSet {
  try {
    const builder = new RangeSetBuilder<Decoration>();
    const { from: bodyFrom, to: bodyTo } = liveBodyBounds(state);
    if (bodyFrom >= bodyTo) return Decoration.none;
    const revealed = computeRevealedLines(state);
    const blockRevealed = (from: number, to: number) => rangeRevealed(revealed, state, from, to);
    syntaxTree(state).iterate({
      from: bodyFrom,
      to: bodyTo,
      enter: (node) => {
        if (node.name === 'Table') {
          if (!blockRevealed(node.from, node.to)) {
            // Line-snap: block replaces must cover whole lines (raw node.to can sit
            // mid-line). Math.max(from, to-1) avoids over-shooting into the next line.
            const fromLine = state.doc.lineAt(node.from);
            const toLine = state.doc.lineAt(Math.max(node.from, node.to - 1));
            const src = state.doc.sliceString(fromLine.from, toLine.to);
            builder.add(fromLine.from, toLine.to, Decoration.replace({ widget: new TableWidget(src, fromLine.from, toLine.to), block: true }));
          }
          return false; // don't descend — the whole table is one block
        }
        if (node.name === 'FencedCode') {
          const info = node.node.getChild('CodeInfo');
          const lang = info ? state.doc.sliceString(info.from, info.to).trim().toLowerCase() : '';
          if (lang === 'mermaid' && !blockRevealed(node.from, node.to)) {
            const body = node.node.getChild('CodeText');
            const code = body ? state.doc.sliceString(body.from, body.to) : '';
            if (code.trim()) {
              const fromLine = state.doc.lineAt(node.from);
              const toLine = state.doc.lineAt(Math.max(node.from, node.to - 1));
              const theme = useAppStore.getState().theme;
              builder.add(fromLine.from, toLine.to, Decoration.replace({ widget: new MermaidWidget(code, theme), block: true }));
            }
          }
          return false; // fenced code is never markdown — never descend
        }
        return undefined;
      },
    });
    return builder.finish();
  } catch {
    return Decoration.none; // fail-soft — never white-screen the editor
  }
}

// StateField (NOT a ViewPlugin — CM6 throws "Block decorations may not be
// specified via plugins" at render for cross-line block replacements).
// Rebuilds on doc change AND selection change (block reveal-on-cursor).
// Block-decoration rebuilds ride layoutFactsEffect (defined in minimap.ts for
// import direction) — the same signal the minimap's own layout model listens
// for, so one background render updates both surfaces in one transaction.

const liveBlockField = StateField.define<DecorationSet>({
  create(state) { return buildBlockDecorations(state); },
  update(deco, tr) {
    if (blockEditActive) return deco; // an in-place cell/node edit is open — don't rebuild/destroy it
    if (tr.docChanged || tr.selection) return buildBlockDecorations(tr.state);
    if (tr.effects.some((e) => e.is(layoutFactsEffect))) return buildBlockDecorations(tr.state);
    // The PARSE FRONTIER moved. buildBlockDecorations reads the syntax tree,
    // and CodeMirror parses lazily and asynchronously — in transactions that
    // change neither the doc nor the selection. Without this, a block sitting
    // past the frontier when the field last ran never gets its widget at all:
    // its height stays that of its raw source lines (a mermaid fence measured
    // as ten lines rather than a rendered diagram), every block below it sits
    // at the wrong offset, and nothing corrects it however long the file is
    // open — the field simply never runs again until an edit or a click.
    // Rebuilding as the frontier advances is what lets the document converge on
    // its true layout on its own.
    const before = syntaxTree(tr.startState);
    const after = syntaxTree(tr.state);
    if (after.length > before.length) return buildBlockDecorations(tr.state);
    return deco;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// Background diagram prewarm. CodeMirror only builds widgets near the viewport,
// so a diagram further down has never rendered and its height is a guess — and
// the guess is what the scrollbar, the gutter and the minimap are drawn from.
// This walks the document on idle and renders the diagrams nobody has scrolled
// to yet, which turns those guesses into measured facts ahead of the reader.
//
// Cheap by construction: renders go through the shared queue (one at a time,
// cached, failures swallowed), a few per pass so a diagram-heavy document warms
// progressively instead of seizing the renderer, and each diagram is requested
// once per view.
const PREWARM_IDLE_MS = 400;
const PREWARM_PER_PASS = 3;
/** Fence bodies are rejoined with this before hashing, so a prewarmed diagram's
 *  cache key matches the one the widget will build from the same source. */
const NL = '\n';

const mermaidPrewarm = ViewPlugin.fromClass(class {
  timer = 0;
  settleTimer = 0;
  requested = new Set<string>();
  view: EditorView;

  constructor(view: EditorView) { this.view = view; this.schedule(); }
  update(u: ViewUpdate) { if (u.docChanged) this.schedule(); }
  destroy() { window.clearTimeout(this.timer); window.clearTimeout(this.settleTimer); }

  schedule() {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.run(), PREWARM_IDLE_MS);
  }

  /** Decode images ahead of the viewport so their display heights are facts.
   *  Height is the natural size scaled to the content width (the same
   *  max-width:100% rule the rendered img obeys) — a measurement of the real
   *  asset, not a guess. Local paths go through the same read_image_data_url
   *  command and cache the widget uses, so this warms that path too. */
  prewarmImages(): boolean {
    let remaining = false;
    const contentW = Math.max(120, this.view.contentDOM.clientWidth - 32);
    const record = (url: string, img: HTMLImageElement) => {
      const w = img.naturalWidth || 1;
      const h = img.naturalHeight || 0;
      // Both constraints, in the order the browser applies them: max-width
      // scales the image down, then max-height clamps what is left. Missing
      // the clamp banked a far-too-tall estimate for any image over the cap —
      // most visibly for remote graphics, which tend to be large and are the
      // ones still relying on the estimate when the pane scrolls past them.
      const scaled = w > contentW ? h * (contentW / w) : h;
      recordWidgetHeight(`img|${url}`, Math.min(scaled, LP_IMG_MAX_HEIGHT));
      this.settled();
    };
    let started = 0;
    for (const line of this.view.state.doc.iterLines()) {
      const m = /!\[[^\]]*\]\(([^)]+)\)/.exec(line);
      if (!m) continue;
      const url = m[1];
      // The sharpest edge of automatic remote loading was here rather than in
      // the widget: this pass runs AHEAD of the viewport, so opening a note
      // contacted every host it mentioned, including for images the reader
      // never scrolled to. Skipped without marking it requested, so the pass
      // picks the image up normally once the reader approves it.
      if (imageBlocked(url) || embeddable(url)) continue;
      const key = `imgwarm|${url}`;
      if (this.requested.has(key) || knownWidgetHeight(`img|${url}`) !== null) continue;
      if (started >= PREWARM_PER_PASS) { remaining = true; break; }
      this.requested.add(key);
      started++;
      const img = new Image();
      img.onload = () => record(url, img);
      if (isRemoteImage(url) || /^data:/i.test(url)) {
        img.src = imageSource(url);
      } else {
        const base = useEditorStore.getState().activeTabPath ?? '';
        const cacheKey = `${base}|${url}`;
        const cached = imageDataUrlCache.get(cacheKey);
        if (cached) img.src = cached;
        else {
          invoke<string>('read_image_data_url', { baseFile: base, src: decodeAddress(url) })
            .then((dataUrl) => { imageDataUrlCache.set(cacheKey, dataUrl); img.src = dataUrl; })
            .catch(() => {}); // unreadable image stays a placeholder
        }
      }
    }
    return remaining;
  }

  /** Every fenced mermaid block in the document, in order. */
  collect(): string[] {
    const blocks: string[] = [];
    let inFence = false;
    let isMermaid = false;
    let buf: string[] = [];
    for (const text of this.view.state.doc.iterLines()) {
      if (/^\s*(```|~~~)/.test(text)) {
        if (!inFence) {
          inFence = true;
          isMermaid = /^\s*(```|~~~)\s*mermaid/i.test(text);
          buf = [];
        } else {
          if (isMermaid && buf.length) blocks.push(buf.join(NL));
          inFence = false;
          isMermaid = false;
        }
        continue;
      }
      if (inFence && isMermaid) buf.push(text);
    }
    return blocks;
  }

  /** A prewarmed diagram's height only becomes VISIBLE to CodeMirror when the
   *  decoration is rebuilt and estimatedHeight is read again. An empty
   *  transaction is enough to trigger that, and is coalesced so a burst of
   *  completing renders costs one rebuild rather than one each. */
  settled() {
    window.clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(
      () => this.view.dispatch({ effects: layoutFactsEffect.of(null) }),
      120,
    );
  }

  run() {
    const moreImages = this.prewarmImages();
    const bucket = pickMermaidTheme(useAppStore.getState().theme);
    const pending = this.collect()
      .filter((code) => !this.requested.has(mermaidCacheKey(bucket, code)));
    // No early return on empty: leftover IMAGE work must still reschedule.
    if (!pending.length) {
      if (moreImages) this.schedule();
      return;
    }
    for (const code of pending.slice(0, PREWARM_PER_PASS)) {
      this.requested.add(mermaidCacheKey(bucket, code));
    }
    prewarmMermaid(bucket, pending, PREWARM_PER_PASS, () => this.settled());
    // More work than one pass takes — continue on the next idle slice.
    if (moreImages || pending.length > PREWARM_PER_PASS) this.schedule();
  }
});

const livePreviewExtensions: Extension[] = [livePreviewPlugin, liveBlockField, livePreviewClicks, mermaidPrewarm, stillSounding];

/**
 * Build the canonical markdown-editor extension set used by
 * both the main EditorPane-driven `MarkdownEditor` and prop-driven
 * embedded editors (e.g. `InlineFileEditor` in the WORK Bootstrap tab).
 *
 * Extracted Pass 1 of the WORK home redesign (2026-04-22). Centralizes
 * the wikilink autocomplete/hover behavior so in-tab
 * editors don't drift from the main editor. The `readOnly` flag mirrors
 * `MarkdownEditor`'s prop: when true, the wikilink autocomplete is
 * dropped (typing-triggered, only useful in edit mode) but the hover
 * preview remains for read-time navigation.
 *
 * The `language` axis (default 'markdown') keys the document parser by
 * file type — derive it with `editorLanguageForPath(path)`. The 'yaml'
 * set is a real YAML parse plus the shared editor chrome; the
 * markdown-only layers (structure gutter, wikilinks, live-preview inline
 * and block passes) key off markdown node types / markdown file
 * conventions and are omitted there.
 */
// Layout-true minimap (see ./minimap.ts — single coordinate system from
// CM's own layout, exact under wraps/masks/widgets). Module-level: the
// ViewPlugin instantiates per view. Driven by appStore.minimapMode.
//
// Cached PER MODE rather than rebuilt: each mode bakes its panel width and
// draw strategy in at construction, and CM extension identity has to stay
// stable across re-renders or every repaint tears the plugin down.
const minimapExtensions = new Map<string, Extension>();
function minimapFor(mode: Exclude<MinimapMode, 'off'>, livePreview: boolean): Extension {
  const key = `${mode}|${livePreview ? 'lp' : 'raw'}`;
  let ext = minimapExtensions.get(key);
  if (!ext) {
    ext = layoutMinimap({ mode, livePreview });
    minimapExtensions.set(key, ext);
  }
  return ext;
}

// Explicit search config, two jobs: pins the Ctrl+F panel placement
// (bottom, operator ruling 2026-07-29 — .cm-panels-bottom border themed)
// and makes the search state field present from mount, so the minimap's
// marker channel can read it deterministically instead of waiting for
// openSearchPanel's appendConfig. The keymap itself still comes from
// basicSetup's searchKeymap.
const searchConfig = search({ top: false });

/** language-data description matching a file's name, or null when the file
 *  has no registered language. Drives the lazy document-level parser for
 *  'code' tabs; the same `languages` array already powers fenced-block
 *  highlighting inside markdown. */
export function codeLanguageDescriptionForPath(path: string): LanguageDescription | null {
  return LanguageDescription.matchFilename(languages, basename(path));
}

export function buildMarkdownExtensions(
  readOnly: boolean,
  language: EditorLanguage = 'markdown',
): Extension[] {
  if (language === 'code') {
    // Plain-source chrome for programming-language files. The document
    // parser itself arrives asynchronously (language-data lazy chunk) via
    // MarkdownEditor's codeLang state — this branch must be complete
    // without it so the editor renders instantly as plain text.
    // NO lineWrapping (IDE convention; also keeps the minimap overlay
    // exact — it assumes one canvas row per doc line).
    return [
      searchConfig,
      editorTheme,
      syntaxHighlighting(markdownHighlightStyle),
      codeFolding(),
      gutterVisibilityField,
      gutterToggleKeymap,
      paletteKeymap,
    ];
  }
  if (language === 'yaml') {
    // First-class YAML parse — `# comment` is a Comment token, never a
    // heading, which is what makes Live/Edit safe for .yaml (the old
    // force-to-'edit' behavior existed because everything parsed as
    // markdown). markdownHighlightStyle's embedded-code tags (string /
    // comment / number / bool / propertyName) are exactly what the yaml
    // grammar emits, so the per-theme syntax palette applies unchanged.
    return [
      searchConfig,
      yaml(),
      EditorView.lineWrapping,
      editorTheme,
      syntaxHighlighting(markdownHighlightStyle),
      codeFolding(),
      gutterVisibilityField,
      gutterToggleKeymap,
      paletteKeymap,
    ];
  }
  return [
    searchConfig,
    // codeLanguages lazy-loads the matching sub-language parser per fenced
    // block (```ts, ```rust, …) so embedded code emits keyword/string/comment
    // tags that the HighlightStyle (Track 5a) colors — editor parity with the
    // preview's highlight.js. Lazy: each language chunk loads on first use.
    markdown({ base: markdownLanguage, codeLanguages: languages }),
    EditorView.lineWrapping,
    editorTheme,
    syntaxHighlighting(markdownHighlightStyle),
    // 2-char structure gutter (Track 5c) — both modes (structure is read-useful too,
    // so embedded read-only editors like the WORK-bootstrap InlineFileEditor get it).
    // codeFolding supplies the fold state the gutter's click-to-fold drives; the
    // default fold gutter is off (basicSetup.foldGutter:false) — the glyph IS the
    // toggle, saving a column. foldKeymap (Ctrl+Shift+[/]) still works.
    codeFolding(),
    structureGutter,
    gutterVisibilityField,
    gutterToggleKeymap,
    paletteKeymap,
    ...(readOnly ? [] : [wikilinkAutocomplete]),
    EditorView.clipboardInputFilter.of(cleanOnPaste),
    wikilinkHover,
  ];
}


interface MarkdownEditorProps {
  readOnly?: boolean;
  /** Live-preview mode (Track 5d) — inline render while editing. */
  livePreview?: boolean;
}

export function MarkdownEditor({ readOnly = false, livePreview = false }: MarkdownEditorProps) {
  const activeTabPath = useEditorStore((s) => s.activeTabPath);
  const tabs = useEditorStore((s) => s.tabs);
  const updateTabContent = useEditorStore((s) => s.updateTabContent);
  const activeTab = tabs.find((t) => t.path === activeTabPath);

  // Pre-warm the mermaid chunk on doc open when Live will render diagrams, so the first
  // diagram doesn't pay the import cost inline. Keyed on the doc (not its content) so it
  // fires once per open; a mermaid fence typed in later is handled by the widget's own import.
  useEffect(() => {
    if (livePreview && activeTab && MERMAID_FENCE_RE.test(activeTab.content)) warmMermaidChunk();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livePreview, activeTabPath]);

  // Register the live view for the OutlineBar (a sibling, not a CM extension).
  // Identity-checked clear on unmount: ResizablePanels remounts this editor on
  // every mode switch, so only null the shared ref if it's still ours.
  const viewRef = useRef<import('@codemirror/view').EditorView | null>(null);
  // The same view as state, for the one effect that has to run again once it
  // exists: a search result that opens the editor is waiting before it does.
  const [readyView, setReadyView] = useState<EditorView | null>(null);
  useEffect(() => () => {
    if (viewRef.current) clearActiveEditorView(viewRef.current);
    // The match count belongs to a live search in a live editor. No update
    // listener fires once the view is gone, so without this the status bar
    // would keep reporting matches for a document that is no longer being
    // searched — or shown at all. Unconditional: after a mode switch the next
    // editor counts afresh when it resumes the search.
    useEditorStore.getState().setSearchMatches(null);
  }, []);

  // Consume a reveal parked by another surface (a content-search hit). Keyed
  // on the CONTENT as well as the request: the <CodeMirror> child applies a
  // new `value` in its own effect, and a child's effects run before its
  // parent's, so by the time this fires the document on screen is the one the
  // reveal names. Doing the scroll at the call site instead would race a view
  // that is still holding the outgoing tab's text.
  const pendingReveal = useEditorStore((s) => s.pendingReveal);
  useEffect(() => {
    if (!pendingReveal || pendingReveal.path !== activeTabPath) return;
    const view = viewRef.current;
    // Off the page: the last tab's editor, with this one's still to come.
    if (!view?.dom.isConnected) return;
    const doc = view.state.doc;
    const term = pendingReveal.query ?? '';
    const needle = term.toLowerCase();
    // Lowercased once; the scan is case-insensitive and so is the seeded query.
    const hay = term ? doc.toString().toLowerCase() : '';
    // Only seed a term the document actually contains. Opening a file BY NAME
    // carries the query too — you searched for a word, and where it appears is
    // the thing you wanted to know — but a filename can match a term the file
    // never uses, and a search panel over zero matches is noise.
    const seed = term.length > 0 && hay.includes(needle);

    if (pendingReveal.line !== null) {
      // The reported line is a HINT. It indexes the file ON DISK, while this
      // buffer is cleanOnLoad output — where that removed lines, the two number
      // the same document differently, by however many layer lines were
      // removed above it. The file can also have been edited between the walk
      // and the click. So: trust the line if the term is on it, otherwise take
      // the occurrence NEAREST to it, which is right under both drifts and
      // degrades to the old behaviour when there is no term at all.
      const hintLine = Math.min(pendingReveal.line + 1, doc.lines);
      let pos = doc.line(hintLine).from;
      if (seed && !doc.line(hintLine).text.toLowerCase().includes(needle)) {
        const after = hay.indexOf(needle, pos);
        const before = hay.lastIndexOf(needle, pos);
        const best = after < 0 ? before
          : before < 0 ? after
            : after - pos <= pos - before ? after : before;
        if (best >= 0) pos = doc.lineAt(best).from;
      }
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
    }

    // Landing on ONE match of a term you searched the whole workspace for is
    // half an answer — the others in this file are the rest of it. Handing the
    // term to CodeMirror's own search lights every match in the document and
    // ticks them all down the minimap, both of which already exist.
    //
    // The panel has to open for either: CM's highlighter returns
    // Decoration.none when there is no panel, and the minimap's tick channel
    // is gated the same way on purpose (getSearchQuery falls back to a
    // selection-derived query, which must never drive repaints).
    if (seed) {
      // PANEL FIRST, then the query. This ordering is load-bearing and was
      // measured, not reasoned: ForgeNTT ships the same seeded find (e85aa4d)
      // and a hand-test there found that a setSearchQuery dispatched BEFORE
      // the panel opens can be lost — openSearchPanel re-derives the query in
      // its own transaction, and any path where the state field is not already
      // installed drops the earlier one silently. Opening first and setting
      // after cannot lose it either way.
      //
      // literal: true because the scan was a plain substring match; without it
      // a term containing a backslash escape would be interpreted rather than
      // found, and the editor would disagree with the result that sent it here.
      // Open the panel, then set the query A FRAME LATER.
      //
      // Measured: Ctrl+F produces ticks and this path did not, and the only
      // structural difference left was WHEN the query is set. Ctrl+F sets it
      // through the panel's own field, which necessarily happens after the
      // panel has mounted; this set it in the same tick as the mount. The
      // panel builds its query from its DOM field values (SearchPanel.commit)
      // and tracks the last one it saw, so a query that lands while it is
      // still assembling is a query it can overwrite from an empty input.
      // Deferring costs one frame and removes the race rather than reasoning
      // about who wins it.
      openSearchPanel(view);
      requestAnimationFrame(() => {
        if (!view.dom.isConnected) return;
        view.dispatch({
          effects: setSearchQuery.of(new SearchQuery({ search: term, caseSensitive: false, literal: true })),
        });
        // openSearchPanel focuses and selects its own field — right when you
        // pressed Ctrl+F, wrong when you arrived by opening a result, where
        // the document is what you came to read. F3 still steps matches.
        view.focus();
      });
    } else {
      view.focus();
    }
    useEditorStore.getState().clearReveal();
  }, [pendingReveal, activeTabPath, activeTab?.content, readyView]);

  // Document language keyed by the active tab's extension. For yaml docs the
  // live-preview plugin set stays OFF even in Live mode — it's a markdown
  // display layer (headings/tables/mermaid) with nothing to render in a YAML
  // tree, so Live for yaml is the editable source view with yaml highlighting.
  const language = editorLanguageForPath(activeTabPath ?? '');

  // Lazy document-level parser for 'code' tabs. The extensions memo can't
  // await, so the editor renders immediately as plain text and the language
  // attaches when its language-data chunk resolves (a reconfigure, not a
  // remount — no flash). Keyed by path so a stale parser never applies to a
  // newly activated tab; desc.support short-circuits synchronously once a
  // language has loaded before.
  const [codeLang, setCodeLang] = useState<{ path: string; ext: Extension } | null>(null);
  useEffect(() => {
    if (language !== 'code' || !activeTabPath) { setCodeLang(null); return; }
    const desc = codeLanguageDescriptionForPath(activeTabPath);
    if (!desc) { setCodeLang(null); return; }
    if (desc.support) { setCodeLang({ path: activeTabPath, ext: desc.support }); return; }
    let cancelled = false;
    desc.load().then((support) => {
      if (!cancelled) setCodeLang({ path: activeTabPath, ext: support });
    }).catch((err) => console.error('Language load failed:', activeTabPath, err));
    return () => { cancelled = true; };
  }, [activeTabPath, language]);

  // CodeMirror only ever holds \n. Given anything else it would take its own
  // text for out of date and replace all of it, as an edit to undo.
  const content = activeTab?.content ?? '';
  const value = useMemo(() => content.replace(/\r\n?/g, '\n'), [content]);
  // Turning web pictures on or off makes the editor anew, where it was: what it
  // has drawn (pictures, table cells, diagrams) was drawn under the other rule.
  const webPictures = useAppStore((s) => s.webPictures);
  const lastPictures = useRef(webPictures);
  const wasAt = useRef<ReturnType<EditorView['scrollSnapshot']> | null>(null);
  if (lastPictures.current !== webPictures) {
    lastPictures.current = webPictures;
    wasAt.current = viewRef.current?.scrollSnapshot() ?? null;
  }

  // Read once, as the editor for this tab is made.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const resumed = useMemo(() => (activeTabPath ? resumeState(activeTabPath, value) : undefined), [activeTabPath, webPictures]);
  // Following a link in the text changes the tab from inside the editor, and
  // the next one should have the keyboard the last one had.
  const lastPath = useRef(activeTabPath);
  const hadFocus = useRef(false);
  if (lastPath.current !== activeTabPath) {
    lastPath.current = activeTabPath;
    hadFocus.current = viewRef.current?.hasFocus ?? false;
  }

  const minimapMode = useAppStore((s) => s.minimapMode);
  const minimap = MINIMAP_MODES[minimapMode] ?? 'off';
  const extensions = useMemo(
    () => [
      ...buildMarkdownExtensions(readOnly, language),
      ...(language === 'code' && codeLang?.path === activeTabPath ? [codeLang.ext] : []),
      editorTopLineTracker,
      cursorTracker,
      searchCountTracker,
      outsideChangesStandAlone,
      EditorView.updateListener.of((u) => {
        if (activeTabPath && (u.docChanged || u.selectionSet)) keepState(activeTabPath, u.state);
      }),
      ...(livePreview && language === 'markdown' ? livePreviewExtensions : []),
      // Minimap for all languages. Its geometry is honest because the
      // document holds no hidden-but-present lines (the dominant distortion
      // once was masked lines); residual wrap drift on long prose
      // lines is proportional and minor.
      ...(minimap === 'off' ? [] : [minimapFor(minimap, livePreview)]),
    ],
    [readOnly, livePreview, language, codeLang, activeTabPath, minimap],
  );

  if (!activeTab) return null;

  return (
    <div data-zoom-region="editor" className="h-full">
      <CodeMirror
        // An editor for each tab, never one passed between them.
        key={`${activeTab.path}|${webPictures}`}
        value={value}
        initialState={resumed}
        theme="none"
        extensions={extensions}
        onCreateEditor={(view) => {
          viewRef.current = view;
          setActiveEditorView(view, activeTab.path);
          publishCursor(view.state);
          // It starts at the top, and says so only once it scrolls.
          useEditorStore.getState().setEditorTopLine(0);
          resumeFind(view);
          if (wasAt.current) view.dispatch({ effects: wasAt.current });
          wasAt.current = null;
          if (hadFocus.current) view.focus();
          hadFocus.current = false;
          setReadyView(view);
        }}
        readOnly={readOnly}
        editable={!readOnly}
        onChange={(value) => {
          if (activeTabPath && !readOnly) {
            updateTabContent(activeTabPath, value);
          }
        }}
        basicSetup={{
          lineNumbers: true,
          foldGutter: false,
          // Active-line highlight OFF in Live mode: its opaque bg-hover band covers
          // the selection on a wrapped line (the selection then only peeks at the
          // line's top/bottom margin). A rendered document view doesn't need it.
          highlightActiveLine: !readOnly && !livePreview,
          bracketMatching: true,
          closeBrackets: !readOnly,
          indentOnInput: !readOnly,
        }}
        className="h-full"
      />
    </div>
  );
}
