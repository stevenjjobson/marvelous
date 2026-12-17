// Region zoom — the consumer the `[data-zoom-region]` markers were left for.
//
// appStore has carried `editorScale` / `previewScale`, their setters, and
// `applyRegionScaleVar` since the panes were built, and both panes have carried
// a `data-zoom-region` attribute naming themselves. Nothing ever read any of
// it: no component called a setter and there was no key or wheel handler, so
// the feature was fully plumbed and completely unreachable. This module is the
// missing half.
//
// The two regions scale by different mechanisms, deliberately. The editor
// scales `--editor-font-size`, because CodeMirror lays out from the font and
// everything in the live view is already sized in `em` off it; the preview
// scales CSS `zoom`, because it is a static document where scaling the box is
// simpler and exact. Both mean "make this bigger" to whoever is reading.
//
// Everything that is not a document is the INTERFACE, and Ctrl+wheel there
// zooms the whole window. That is the webview's own zoom rather than CSS on the
// bars and panels: menus, dialogs and pointer positions all stay in one
// coordinate space. The document grows with it, and its own scale applies on top.

import { getCurrentWebview } from '@tauri-apps/api/webview';
import { EditorView } from '@codemirror/view';
import { useAppStore } from '../stores/appStore';

export type ZoomRegion = 'editor' | 'preview' | 'ui';
type Region = ZoomRegion;

const MIN = 0.5;
const MAX = 3.0;
const STEP = 0.1;
// Tighter than a document's: past these the controls that undo it are too small
// to read, or no longer fit a small window.
const UI_MIN = 0.7;
const UI_MAX = 2.0;

/** The region the pointer was last over. A keyboard shortcut needs a target,
 *  and `document.activeElement` only ever answers for the editor — the preview
 *  holds no focusable content, so a reader zooming what they are looking at
 *  would otherwise get nothing. */
let hovered: Region | null = null;

function regionOf(target: unknown): Region | null {
  const el = target instanceof Element ? target : null;
  const host = el?.closest('[data-zoom-region]');
  const name = host instanceof HTMLElement ? host.dataset.zoomRegion : null;
  return name === 'editor' || name === 'preview' ? name : null;
}

function scaleOf(region: Region): number {
  const s = useAppStore.getState();
  return region === 'editor' ? s.editorScale : region === 'preview' ? s.previewScale : s.uiScale;
}

function applyUi(scale: number): void {
  const next = Math.min(UI_MAX, Math.max(UI_MIN, Math.round(scale * 100) / 100));
  useAppStore.getState().setUiScale(next);
  void getCurrentWebview().setZoom(next).catch((err) => console.error('Interface zoom failed:', err));
}

function apply(region: Region, scale: number): void {
  if (region === 'ui') {
    applyUi(scale);
    return;
  }
  const next = Math.min(MAX, Math.max(MIN, Math.round(scale * 100) / 100));
  const s = useAppStore.getState();
  if (region === 'preview') {
    s.setPreviewScale(next);
    return;
  }
  s.setEditorScale(next);
  // A font-size change moves every line height at once. CodeMirror caches those
  // in its height map and positions BOTH gutters and the minimap from it, so
  // without an explicit measure the gutters keep the old geometry until some
  // unrelated transaction happens to invalidate it. Every editor on screen,
  // since a comparison shows two.
  for (const el of document.querySelectorAll<HTMLElement>('.cm-editor')) {
    EditorView.findFromDOM(el)?.requestMeasure();
  }
}

function bump(region: Region, direction: 1 | -1): void {
  apply(region, scaleOf(region) + direction * STEP);
}

/** One step in or out. Exported for the status-bar control, so the clamping and
 *  the editor's follow-up requestMeasure live here rather than being repeated
 *  by every caller that wants to change a scale. */
export function zoomStep(region: Region, direction: 1 | -1): void {
  bump(region, direction);
}

/** Back to 100%. */
export function zoomReset(region: Region): void {
  apply(region, 1);
}

function onWheel(e: WheelEvent): void {
  if (!e.ctrlKey && !e.metaKey) return;
  // An inline diagram's pan/zoom sits nearer the pointer and calls
  // preventDefault on every Ctrl+wheel it consumes (lib/pan-zoom), and the
  // event bubbles up to us afterwards — so `defaultPrevented` is an exact
  // "something closer owns this gesture" signal. Checking it rather than
  // sniffing for diagram classes leaves the shipped mermaid zoom untouched and
  // keeps this module ignorant of what a diagram looks like.
  if (e.defaultPrevented) return;
  const region = regionOf(e.target);
  e.preventDefault();
  if (region) bump(region, e.deltaY < 0 ? 1 : -1);
  else wheelUi(e);
}

/** Distance a pinch has covered towards the next interface step. */
let uiTravel = 0;
let uiTravelAt = 0;

/** One step per wheel notch. A touchpad pinch arrives as Ctrl+wheel too, but as
 *  dozens of small events, and a step for each would run to the limit at once,
 *  so those add up to a step instead.
 *
 *  A notch is at least 33 pixels (Windows set to one line at a time), halved
 *  with the interface at 200%. Set to scroll by the page, it is not measured in
 *  pixels at all. */
function wheelUi(e: WheelEvent): void {
  let step = e.deltaY;
  if (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(e.deltaY) < 15) {
    if (e.timeStamp - uiTravelAt > 300 || uiTravel * e.deltaY < 0) uiTravel = 0;
    uiTravelAt = e.timeStamp;
    uiTravel += e.deltaY;
    if (Math.abs(uiTravel) < 40) return;
    step = uiTravel;
  }
  uiTravel = 0;
  if (step !== 0) bump('ui', step < 0 ? 1 : -1);
}

function onKeyDown(e: KeyboardEvent): void {
  if ((!e.ctrlKey && !e.metaKey) || e.altKey) return;
  // Match on `code`, not `key`: the shifted form of `=` is `+`, and someone
  // pressing Ctrl+Shift+= plainly means Ctrl+=. `code` is the same either way.
  const dir =
    e.code === 'Equal' || e.code === 'NumpadAdd' ? 1
    : e.code === 'Minus' || e.code === 'NumpadSubtract' ? -1
    : e.code === 'Digit0' || e.code === 'Numpad0' ? 0
    : null;
  if (dir === null) return;
  // With no document on screen there is only the interface left to mean.
  const region = document.querySelector('[data-zoom-region]')
    ? regionOf(document.activeElement) ?? hovered
    : 'ui';
  if (!region) return;
  e.preventDefault();
  if (dir === 0) apply(region, 1.0);
  else bump(region, dir);
}

function onPointerOver(e: PointerEvent): void {
  // Sticky: moving out over chrome keeps the last real region, so a shortcut
  // pressed with the pointer parked on the status bar still lands somewhere
  // sensible.
  hovered = regionOf(e.target) ?? hovered;
}

/** Module scope, called once from main — a React effect would double-register
 *  under StrictMode, the same reason the close guard and file watcher live
 *  there. */
export function initZoom(): void {
  // The store restores persisted scales in its initialiser, but the CSS
  // variables they drive are written by the SETTERS, so a restored value has to
  // be pushed through once at boot or the app would paint at 100% while the
  // store claimed otherwise.
  const s = useAppStore.getState();
  s.setEditorScale(s.editorScale);
  s.setPreviewScale(s.previewScale);
  if (s.uiScale !== 1) applyUi(s.uiScale);

  window.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('pointerover', onPointerOver);
}
