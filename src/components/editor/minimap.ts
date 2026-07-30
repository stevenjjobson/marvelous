import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { getSearchQuery, searchPanelOpen } from '@codemirror/search';
import type { Extension } from '@codemirror/state';

/**
 * Layout-true minimap. Replaces @replit/codemirror-minimap, whose canvas is
 * drawn in DOC-LINE space while its overlay tracks SCROLL-PIXEL space — two
 * coordinate systems that disagree whenever lines wrap, ranges are hidden,
 * or widgets add height (measured: permanently offset on real files).
 *
 * Single coordinate system: CodeMirror's own layout. Every y-position comes
 * from `view.lineBlockAt(...).top` and the scale from `view.contentHeight` —
 * the same numbers the editor scrolls by — so canvas rows, the viewport
 * overlay, and click/drag targets CANNOT drift from the text. Always-fit
 * scaling (whole document on the panel; no canvas scrolling).
 *
 * Draw paths are split for cost: scrolling only moves the overlay div;
 * the bar canvas repaints on doc/geometry changes (debounced while typing)
 * and on theme switches (data-theme observer — colors resolve at draw).
 */

const WIDTH = 84;
const GUTTER_W = 4;
const MAX_SCALE = 0.25; // tiny docs: don't blow bars up past 1/4 of real size
const MAX_LINES = 20000; // beyond this, bars are skipped (overlay still works)
const TYPING_DEBOUNCE_MS = 120;
const SEARCH_LANE_W = 4; // right-edge tick lane (diff owns the left strip)
const MAX_SEARCH_MATCHES = 2000; // ticks saturate visually long before this

export interface MinimapSpec {
  /** 1-based doc lines to mark changed (diff view). */
  changed?: ReadonlySet<number>;
  /** CSS custom property for the changed-line color, resolved at draw time
   *  (canvas can't use var() strings) so theme switches repaint correctly. */
  colorVar?: string;
}

export function layoutMinimap(spec: MinimapSpec = {}): Extension {
  const changed = spec.changed ?? new Set<number>();
  const colorVar = spec.colorVar ?? '--color-accent';

  // Reserve the panel's width via CM's own attribute system — CM rewrites
  // contentDOM's style attribute during updates, so a hand-set inline
  // padding survives only on quiet views (it held in the static diff panes
  // and was wiped in live/edit). contentAttributes merges persistently.
  const reserveWidth = EditorView.contentAttributes.of({
    style: `padding-right: ${WIDTH + 12}px`,
  });

  const plugin = ViewPlugin.fromClass(
    class {
      panel = document.createElement('div');
      canvas = document.createElement('canvas');
      overlay = document.createElement('div');
      rafBars = 0;
      rafOverlay = 0;
      typingTimer = 0;
      themeObserver: MutationObserver;
      drag: { grabOffset: number } | null = null;
      view: EditorView;

      constructor(view: EditorView) {
        this.view = view;
        this.panel.style.cssText =
          `position:absolute;top:0;right:0;bottom:0;width:${WIDTH}px;z-index:5;` +
          'cursor:pointer;background:var(--color-bg-editor);' +
          'border-left:1px solid var(--color-border);contain:strict;user-select:none;';
        this.canvas.style.cssText = 'width:100%;height:100%;display:block;';
        this.overlay.style.cssText =
          'position:absolute;left:0;right:0;pointer-events:none;border-radius:2px;' +
          'background:color-mix(in srgb, var(--color-text-primary) 10%, transparent);' +
          'border:1px solid color-mix(in srgb, var(--color-text-primary) 20%, transparent);';
        this.panel.appendChild(this.canvas);
        this.panel.appendChild(this.overlay);
        view.dom.appendChild(this.panel); // .cm-editor is position:relative
        view.scrollDOM.addEventListener('scroll', this.onScroll);
        this.panel.addEventListener('mousedown', this.onMouseDown);
        window.addEventListener('mousemove', this.onMouseMove);
        window.addEventListener('mouseup', this.onMouseUp);
        // Colors resolve at draw time; a theme switch changes them without
        // any CM update, so watch the root's data-theme attribute.
        this.themeObserver = new MutationObserver(() => this.scheduleBars(false));
        this.themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-theme'],
        });
        this.scheduleBars(false);
      }

      update(u: ViewUpdate) {
        if (u.docChanged) this.scheduleBars(true); // debounce while typing
        else if (u.geometryChanged) this.scheduleBars(false);
        else if (this.searchStateChanged(u)) this.scheduleBars(false);
        else if (u.viewportChanged) this.scheduleOverlay();
      }

      /** Search transactions (query edits, panel toggle, findNext moving the
       *  selection) change none of doc/geometry/viewport — detect them here.
       *  Gated on panel-open: getSearchQuery falls back to a selection-derived
       *  defaultQuery when the search field is absent, which must never drive
       *  repaints (ordinary editing stays zero-cost). */
      searchStateChanged(u: ViewUpdate): boolean {
        try {
          const was = searchPanelOpen(u.startState);
          const is = searchPanelOpen(u.state);
          if (was !== is) return true; // ticks appear/vanish with the panel
          if (!is) return false;
          if (u.selectionSet) return true; // active-match band follows findNext
          return !getSearchQuery(u.startState).eq(getSearchQuery(u.state));
        } catch {
          return false; // fail-soft — never white-screen the editor
        }
      }

      /** Content CSS px -> panel CSS px. Always-fit: whole doc on the panel. */
      k(): number {
        return Math.min(this.panel.clientHeight / Math.max(this.view.contentHeight, 1), MAX_SCALE);
      }

      onScroll = () => this.scheduleOverlay();

      scheduleOverlay() {
        cancelAnimationFrame(this.rafOverlay);
        this.rafOverlay = requestAnimationFrame(() => this.positionOverlay());
      }

      scheduleBars(debounce: boolean) {
        window.clearTimeout(this.typingTimer);
        if (debounce) {
          this.typingTimer = window.setTimeout(() => this.scheduleBars(false), TYPING_DEBOUNCE_MS);
          this.scheduleOverlay(); // keep the viewport indicator live meanwhile
          return;
        }
        cancelAnimationFrame(this.rafBars);
        this.rafBars = requestAnimationFrame(() => {
          this.drawBars();
          this.positionOverlay();
        });
      }

      positionOverlay() {
        const k = this.k();
        const { scrollTop, clientHeight } = this.view.scrollDOM;
        this.overlay.style.top = `${scrollTop * k}px`;
        this.overlay.style.height = `${Math.max(8, clientHeight * k)}px`;
      }

      drawBars() {
        const { view, canvas, panel } = this;
        const H = panel.clientHeight;
        const W = WIDTH;
        if (H === 0) return;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
          canvas.width = Math.round(W * dpr);
          canvas.height = Math.round(H * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);

        const k = this.k();
        const doc = view.state.doc;
        if (doc.lines > MAX_LINES) return;

        // Resolved once per bar repaint (infrequent), never per scroll frame.
        const style = getComputedStyle(view.dom);
        const textColor = style.color;
        const accent = style.getPropertyValue('--color-accent').trim() || textColor;
        const changeColor = style.getPropertyValue(colorVar).trim() || accent;
        // Search marks: hue alone can't carry a 4px tick, so the channel is
        // built on luminance — warning is the amber family in all 12 themes,
        // bright against every accent and bg (the overview-ruler convention),
        // and while matches show, the texture below is dimmed so the marks
        // win by contrast of context, not color trivia.
        const searchColor = style.getPropertyValue('--color-warning').trim() || accent;

        const left = GUTTER_W + 3;
        const drawable = W - left - 4;
        const charW = drawable / 110; // ~110 columns mapped onto the panel

        // Changed-line bands under the text runs: full-width translucent
        // wash so diff clusters read at a glance; saturated strip at the
        // left edge on top.
        for (const ln of changed) {
          if (ln < 1 || ln > doc.lines) continue;
          const block = view.lineBlockAt(doc.line(ln).from);
          const y = block.top * k;
          const h = Math.max(2, block.height * k);
          ctx.globalAlpha = 0.16;
          ctx.fillStyle = changeColor;
          ctx.fillRect(GUTTER_W, y, W - GUTTER_W, h);
          ctx.globalAlpha = 1;
          ctx.fillRect(0, y, GUTTER_W, h);
        }

        // Search matches — panel-open gated (same reason as searchStateChanged:
        // the defaultQuery selection fallback must never paint). The active
        // match gets a full-width wash UNDER the text, same layering as the
        // diff bands; every match collects a tick for the right-edge lane,
        // drawn AFTER the text so dense texture can't bury it. The lane's
        // 4px is free by construction: word runs end at W-4, diff owns the
        // left strip.
        let searchTicks: { y: number; h: number }[] = [];
        try {
          if (searchPanelOpen(view.state)) {
            const query = getSearchQuery(view.state);
            if (query.search && query.valid) {
              const sel = view.state.selection.main;
              const cursor = query.getCursor(view.state) as Iterator<{ from: number; to: number }>;
              let guard = 0; // absolute cycle cap — pathological regexps
              for (let step = cursor.next(); !step.done; step = cursor.next()) {
                if (searchTicks.length >= MAX_SEARCH_MATCHES || ++guard > 10000) break;
                const { from, to } = step.value;
                if (from === to) continue; // zero-length regexp match (a*) — no tick
                const block = view.lineBlockAt(from);
                const y = block.top * k;
                const h = Math.max(2, block.height * k);
                searchTicks.push({ y, h });
                if (from === sel.from && to === sel.to) {
                  ctx.globalAlpha = 0.18;
                  ctx.fillStyle = searchColor;
                  ctx.fillRect(GUTTER_W, y, W - GUTTER_W, h);
                }
              }
            }
          }
        } catch {
          searchTicks = []; // fail-soft — a bad query must never break the minimap
        }
        ctx.globalAlpha = 1;

        // Word-run texture: each whitespace-separated run at its true
        // column — the canvas shows the document's actual shape. Faded
        // while search matches are showing (headings included — that is
        // what keeps them from competing with the marks).
        const dim = searchTicks.length > 0 ? 0.35 : 1;
        for (let i = 1; i <= doc.lines; i++) {
          const line = doc.line(i);
          const text = line.text;
          if (text.length === 0) continue;
          const block = view.lineBlockAt(line.from);
          const y = block.top * k;
          const h = Math.max(1, block.height * k - 0.6);
          const isHeading = /^#{1,6}\s/.test(text);
          ctx.fillStyle = isHeading ? accent : textColor;
          ctx.globalAlpha = (isHeading ? 0.85 : 0.42) * dim;
          let run = -1;
          const limit = Math.min(text.length, 160);
          for (let c = 0; c <= limit; c++) {
            const ws = c === limit || text.charCodeAt(c) === 32 || text.charCodeAt(c) === 9;
            if (!ws && run === -1) run = c;
            else if (ws && run !== -1) {
              const x = left + Math.min(run, 110) * charW;
              const w = Math.max(charW, (Math.min(c, 110) - Math.min(run, 110)) * charW);
              ctx.fillRect(x, y, w, h);
              run = -1;
            }
          }
        }
        ctx.globalAlpha = 1;

        // Search tick lane — opaque, on top of everything.
        ctx.fillStyle = searchColor;
        for (const t of searchTicks) ctx.fillRect(W - SEARCH_LANE_W, t.y, SEARCH_LANE_W, t.h);
      }

      panelY(e: MouseEvent): number {
        return e.clientY - this.panel.getBoundingClientRect().top;
      }

      scrollToPanelY(y: number, grabOffset: number) {
        const k = this.k();
        const { scrollDOM } = this.view;
        const target = (y - grabOffset) / k;
        scrollDOM.scrollTop = Math.max(
          0,
          Math.min(target, scrollDOM.scrollHeight - scrollDOM.clientHeight),
        );
      }

      onMouseDown = (e: MouseEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const y = this.panelY(e);
        const k = this.k();
        const overlayTop = this.view.scrollDOM.scrollTop * k;
        const overlayH = Math.max(8, this.view.scrollDOM.clientHeight * k);
        const onOverlay = y >= overlayTop && y <= overlayTop + overlayH;
        // Grab the overlay where clicked; a click outside jumps first
        // (centering the viewport there), then drags from center.
        const grabOffset = onOverlay ? y - overlayTop : overlayH / 2;
        this.drag = { grabOffset };
        if (!onOverlay) this.scrollToPanelY(y, grabOffset);
      };

      onMouseMove = (e: MouseEvent) => {
        if (!this.drag) return;
        e.preventDefault();
        this.scrollToPanelY(this.panelY(e), this.drag.grabOffset);
      };

      onMouseUp = () => {
        this.drag = null;
      };

      destroy() {
        cancelAnimationFrame(this.rafBars);
        cancelAnimationFrame(this.rafOverlay);
        window.clearTimeout(this.typingTimer);
        this.themeObserver.disconnect();
        this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
        this.panel.removeEventListener('mousedown', this.onMouseDown);
        window.removeEventListener('mousemove', this.onMouseMove);
        window.removeEventListener('mouseup', this.onMouseUp);
        this.panel.remove();
      }
    },
  );

  return [plugin, reserveWidth];
}
