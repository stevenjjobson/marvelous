// A PDF, one page at a time. Drawn with pdf.js, because the engine's own viewer
// keeps the pointer to itself and cannot say what a page reads.

import { getDocument, GlobalWorkerOptions, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { ObjectState, Viewer } from '../../lib/object-types';

// What some documents need besides: character maps, fonts they name without
// bringing along, and decoders for scans.
const EXTRAS = import.meta.glob<string>(
  '/node_modules/pdfjs-dist/{cmaps/*.bcmap,standard_fonts/*.{pfb,ttf},wasm/*.wasm}',
  { query: '?url&no-inline', import: 'default', eager: true },
);
const FOLDER: Record<string, string> = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };

class Extras {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = EXTRAS[`/node_modules/pdfjs-dist/${FOLDER[kind]}/${filename}`];
    if (!url) throw new Error(`pdf.js asked for ${filename}`);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
}

GlobalWorkerOptions.workerSrc = workerUrl;
/** One for all of them. Each document would otherwise start its own. */
let worker: PDFWorker | null = null;

function open(url: string) {
  worker ??= new PDFWorker();
  return getDocument({ url, worker, BinaryDataFactory: Extras, useWorkerFetch: false });
}

async function reading<T>(url: string, read: (doc: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const task = open(url);
  try {
    return await read(await task.promise);
  } finally {
    void task.destroy();
  }
}

const pageOf = (state: ObjectState, pages: number) =>
  Math.min(pages, Math.max(1, typeof state.page === 'number' ? Math.round(state.page) : 1));

export const pdf: Viewer = {
  bar: 32,

  mount(host, ctx) {
    const sheet = document.createElement('div');
    sheet.className = 'object-page';
    const bar = document.createElement('div');
    bar.className = 'object-page-bar';
    const button = (sign: string, title: string, by: number) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = sign;
      b.title = title;
      b.addEventListener('click', () => go(page + by));
      return b;
    };
    const back = button('‹', 'Previous page', -1);
    const on = button('›', 'Next page', 1);
    const number = document.createElement('input');
    number.setAttribute('aria-label', 'Page');
    number.inputMode = 'numeric';
    number.addEventListener('change', () => go(Number.parseInt(number.value, 10) || page));
    number.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') number.blur(); });
    const of = document.createElement('span');
    bar.append(back, number, of, on);
    host.append(sheet, bar);

    const task = open(ctx.url);
    let doc: PDFDocumentProxy | null = null;
    let page = 1;
    let gone = false;
    let turn = 0;
    let drawnFor = 0;

    const draw = async () => {
      const width = sheet.clientWidth;
      if (!doc || !width) return; // hidden: drawn once it has a width
      const mine = ++turn;
      const shown = await doc.getPage(page);
      const { width: own } = shown.getViewport({ scale: 1 });
      // Twice as sharp as it has to be, for a view that is zoomed in.
      const viewport = shown.getViewport({ scale: Math.min(4096, width * window.devicePixelRatio * 2) / own });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await shown.render({ canvas, viewport }).promise;
      if (gone || mine !== turn) return;
      drawnFor = width;
      sheet.replaceChildren(canvas);
      ctx.ready();
    };
    const failed = () => { if (!gone) ctx.fail('This PDF cannot be shown here.'); };
    const show = () => {
      number.value = String(page);
      back.disabled = page <= 1;
      on.disabled = page >= (doc?.numPages ?? 1);
      draw().catch(failed);
    };
    const go = (to: number) => {
      if (!doc) return;
      page = pageOf({ page: to }, doc.numPages);
      ctx.remember({ page });
      show();
    };

    let soon = 0;
    const resized = new ResizeObserver(() => {
      if (!doc || !sheet.clientWidth || Math.abs(sheet.clientWidth - drawnFor) < 8) return;
      window.clearTimeout(soon);
      soon = window.setTimeout(() => void draw().catch(failed), 250);
    });
    resized.observe(sheet);

    task.promise.then((opened) => {
      if (gone) return;
      doc = opened;
      page = pageOf(ctx.state, doc.numPages);
      of.textContent = `of ${doc.numPages}`;
      show();
    }).catch(failed);

    return {
      destroy: () => {
        gone = true;
        window.clearTimeout(soon);
        resized.disconnect();
        void task.destroy();
      },
    };
  },

  facts: (url) => reading(url, async (doc) => {
    const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 });
    return { width, height, pages: doc.numPages };
  }),

  stub: ({ pages }) => (pages ? `PDF: ${pages} ${pages === 1 ? 'page' : 'pages'}` : 'PDF'),

  text: (url, state) => reading(url, async (doc) => {
    const { items } = await (await doc.getPage(pageOf(state, doc.numPages))).getTextContent();
    return items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('');
  }),
};
