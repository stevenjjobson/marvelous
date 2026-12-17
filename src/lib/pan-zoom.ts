// Wheel-zoom + drag-pan for a fixed-size viewport with scalable content.
//
// Imperative and framework-free on purpose: the live-preview mermaid widget is
// hand-built DOM inside CodeMirror while Preview and the expand overlay are
// React, and all three attach the same helper.
//
// The content is moved with a single `transform`, which does NOT participate in
// layout — so scaling a diagram inside a CodeMirror block widget cannot change
// the widget's measured height, and cannot drift the gutters CM positions from
// that height. (Restructuring the DOM around the content CAN change layout;
// that is the host's problem, not this module's — see .cm-lp-mermaid-layer.)

export interface PanZoomState {
  scale: number;
  tx: number;
  ty: number;
}

export interface PanZoomOptions {
  /** When true (the default) a bare wheel is left alone to scroll the page and
   *  only Ctrl/Cmd+wheel zooms. False suits a surface that owns the whole
   *  viewport, like the expand overlay. */
  requireModifier?: boolean;
  minScale?: number;
  maxScale?: number;
  /** A surface with no edges: it pans anywhere at any scale, a bare wheel pans
   *  and Ctrl+wheel zooms. It also takes the wheel before anything inside it,
   *  so a diagram lying on the surface does not zoom on its own. */
  free?: boolean;
  /** Seed state — used to restore a diagram's zoom after its DOM was recycled. */
  initial?: PanZoomState;
  /** Fires on every scale change and at the end of every drag, and throughout a
   *  drag on a free surface. Drives both the
   *  zoom-state persistence write-back and the host's reset-button visibility. */
  onChange?: (state: PanZoomState) => void;
}

export interface PanZoomHandle {
  reset: () => void;
  detach: () => void;
  getState: () => PanZoomState;
  setState: (state: PanZoomState) => void;
  /** Zoom by a factor about the middle of the viewport. */
  zoomBy: (factor: number) => void;
}

export function attachPanZoom(
  viewport: HTMLElement,
  content: HTMLElement,
  opts: PanZoomOptions = {},
): PanZoomHandle {
  const minScale = opts.minScale ?? 1;
  const maxScale = opts.maxScale ?? 8;
  const requireModifier = opts.requireModifier ?? true;
  const free = opts.free ?? false;
  const restScale = free ? 1 : minScale;

  let scale = opts.initial?.scale ?? restScale;
  let tx = opts.initial?.tx ?? 0;
  let ty = opts.initial?.ty ?? 0;

  content.style.transformOrigin = '0 0';
  // Without this, dragging an SVG inside contentEditable starts Chromium's
  // native image drag instead of a pan.
  content.setAttribute('draggable', 'false');

  /** CSS `zoom` on an ancestor (the preview pane uses it) makes client-space
   *  pixels differ from the local pixels a transform is written in. Measured
   *  per gesture rather than cached — the pane's zoom is user-adjustable. */
  function zoomFactor(): number {
    const w = viewport.offsetWidth;
    if (!w) return 1;
    const ratio = viewport.getBoundingClientRect().width / w;
    return ratio > 0 ? ratio : 1;
  }

  /** Painted size of the content — layout size is unscaled, so scale it here. */
  function painted(): { w: number; h: number } {
    return { w: content.offsetWidth * scale, h: content.offsetHeight * scale };
  }

  function canPan(): boolean {
    if (free) return true;
    const { w, h } = painted();
    // Half-pixel slack: at fit the two are equal and rounding shouldn't offer a
    // grab cursor for a pan that can't move anything.
    return w > viewport.clientWidth + 0.5 || h > viewport.clientHeight + 0.5;
  }

  function clamp(): void {
    if (free) return;
    const { w, h } = painted();
    const limX = viewport.clientWidth - w;
    const limY = viewport.clientHeight - h;
    // Overflowing → keep the content covering the viewport. Fitting → pin to 0,
    // which is what makes panning inert until the user zooms in.
    tx = limX < 0 ? Math.min(0, Math.max(limX, tx)) : 0;
    ty = limY < 0 ? Math.min(0, Math.max(limY, ty)) : 0;
  }

  function apply(): void {
    content.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    viewport.style.cursor = canPan() ? 'grab' : '';
  }

  function emit(): void {
    opts.onChange?.({ scale, tx, ty });
  }

  function zoomAt(clientX: number, clientY: number, factor: number): void {
    const next = Math.min(maxScale, Math.max(minScale, scale * factor));
    if (next === scale) return;
    const z = zoomFactor();
    const rect = viewport.getBoundingClientRect();
    // Pointer in viewport-local pixels.
    const px = (clientX - rect.left) / z;
    const py = (clientY - rect.top) / z;
    // Hold the content point under the cursor fixed: solve for the translation
    // that keeps (px, py) mapping to the same place in content space.
    const cx = (px - tx) / scale;
    const cy = (py - ty) / scale;
    tx = px - cx * next;
    ty = py - cy * next;
    scale = next;
    clamp();
    apply();
    emit();
  }

  function onWheel(e: WheelEvent): void {
    if (free) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.ctrlKey && !e.metaKey) {
        // Shift turns a plain mouse wheel sideways, as everywhere else.
        const sideways = e.shiftKey && e.deltaX === 0;
        tx -= sideways ? e.deltaY : e.deltaX;
        ty -= sideways ? 0 : e.deltaY;
        apply();
        emit();
        return;
      }
    }
    if (requireModifier && !e.ctrlKey && !e.metaKey) return; // let the page scroll
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.002));
  }

  let dragging = false;
  let pointerId = -1;
  let lastX = 0;
  let lastY = 0;
  let gestureZoom = 1;

  function onPointerDown(e: PointerEvent): void {
    if ((e.button !== 0 && !(free && e.button === 1)) || !canPan()) return;
    // Never start a pan from a control inside the viewport. Cancelling
    // pointerdown suppresses the compatibility mouse events derived from it —
    // click included — so capturing here would silently swallow the click of
    // every button we host (the reset control did exactly that).
    if ((e.target as Element | null)?.closest?.('button, a, [data-panzoom-ignore]')) return;
    e.preventDefault();
    dragging = true;
    pointerId = e.pointerId;
    gestureZoom = zoomFactor();
    lastX = e.clientX;
    lastY = e.clientY;
    try { viewport.setPointerCapture(pointerId); } catch { /* capture is best-effort */ }
    viewport.style.cursor = 'grabbing';
  }

  function onPointerMove(e: PointerEvent): void {
    if (!dragging) return;
    tx += (e.clientX - lastX) / gestureZoom;
    ty += (e.clientY - lastY) / gestureZoom;
    lastX = e.clientX;
    lastY = e.clientY;
    clamp();
    apply();
    // A free surface draws its backdrop from this, so it has to keep up.
    if (free) emit();
  }

  function endDrag(): void {
    if (!dragging) return;
    dragging = false;
    try { viewport.releasePointerCapture(pointerId); } catch { /* already gone */ }
    apply();
    emit();
  }

  function reset(): void {
    scale = restScale;
    tx = 0;
    ty = 0;
    clamp();
    apply();
    emit();
  }

  viewport.addEventListener('wheel', onWheel, { passive: false, capture: free });
  viewport.addEventListener('pointerdown', onPointerDown);
  viewport.addEventListener('pointermove', onPointerMove);
  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);
  if (!free) viewport.addEventListener('dblclick', reset);

  clamp();
  apply();

  return {
    reset,
    getState: () => ({ scale, tx, ty }),
    setState(state) {
      ({ scale, tx, ty } = state);
      clamp();
      apply();
      emit();
    },
    zoomBy(factor) {
      const r = viewport.getBoundingClientRect();
      zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
    },
    detach() {
      endDrag();
      viewport.removeEventListener('wheel', onWheel, { capture: free });
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('pointermove', onPointerMove);
      viewport.removeEventListener('pointerup', endDrag);
      viewport.removeEventListener('pointercancel', endDrag);
      viewport.removeEventListener('dblclick', reset);
      viewport.style.cursor = '';
    },
  };
}
