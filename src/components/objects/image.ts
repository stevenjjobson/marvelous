import type { Viewer } from '../../lib/object-types';

/** Read by us and not by the <img>: no picture may name the asset protocol, or a
 *  document could too (see the policy in index.html). */
async function read(url: string): Promise<string> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error('not read');
  return URL.createObjectURL(await answer.blob());
}

async function load(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  const own = await read(url);
  try {
    img.src = own;
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
    return img;
  } finally {
    URL.revokeObjectURL(own);
  }
}

export const image: Viewer = {
  mount(host, ctx) {
    const img = document.createElement('img');
    img.className = 'object-picture';
    img.alt = '';
    // The engine's own drag would start instead of the object's.
    img.draggable = false;
    img.decoding = 'async';
    const fail = () => ctx.fail('This picture cannot be shown here.');
    img.addEventListener('load', ctx.ready);
    img.addEventListener('error', fail);
    let own = '';
    let gone = false;
    // Only once it comes near the screen: a page can hold hundreds.
    const near = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return;
      near.disconnect();
      read(ctx.url).then((url) => {
        if (gone) { URL.revokeObjectURL(url); return; }
        own = url;
        img.src = url;
      }, () => { if (!gone) fail(); });
    }, { rootMargin: '1000px' });
    near.observe(host);
    host.append(img);
    return {
      destroy: () => {
        gone = true;
        near.disconnect();
        img.removeAttribute('src');
        if (own) URL.revokeObjectURL(own);
      },
    };
  },
  facts: (url) => load(url).then((img) => ({ width: img.naturalWidth, height: img.naturalHeight })),
  stub: ({ width, height }) => (width && height ? `Image: ${width} × ${height}` : 'Image'),
  // The clipboard takes a picture only as PNG.
  picture: async (url) => {
    const img = await load(url);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return new Promise((r) => canvas.toBlob(r, 'image/png'));
  },
};
