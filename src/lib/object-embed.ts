// An object inside a document: `![](clip.mp4)`. The preview and the live editor
// both show it through here. Pictures are not among them, since both have shown
// those all along.

import { invoke } from '@tauri-apps/api/core';
import { objectTypeFor, type ObjectState } from './object-types';
import { mountObject, type MountedObject } from './object-view';
import { basename } from './path';

/** Where each was left, for as long as the app runs: a document is drawn afresh
 *  on every change of view, and cannot itself be written in for this. Kept under
 *  the path for a file in a tab of its own, and under document and address for
 *  one in a document, so that one file shown at two pages stays at two. */
const places = new Map<string, ObjectState>();
export const placeOf = (key: string): ObjectState | undefined => places.get(key);
export const keepPlace = (key: string, patch: ObjectState): void => { places.set(key, { ...places.get(key), ...patch }); };

/** A link's address as a path, and the part of the file it points at. */
function parts(src: string): { file: string; link: string } {
  const [, file, link] = /^([^#?]*)(.*)$/s.exec(src)!;
  return { file: decodeAddress(file), link };
}

/** Addresses in markdown have spaces, accents and `#` encoded. */
export function decodeAddress(src: string): string {
  try { return decodeURIComponent(src); } catch { return src; } // a literal % in a file name
}

/** Whether this is something to show other than a picture. */
export function embeddable(src: string): boolean {
  const type = /^(data|blob):/i.test(src) ? null : objectTypeFor(parts(src).file);
  return type !== null && type.id !== 'image';
}

export interface Embed {
  dom: HTMLElement;
  destroy: () => void;
  /** It can be heard, so it should go on when it scrolls out of sight. */
  sounding: () => boolean;
}

/** In the preview a paragraph added above makes React take an embed down and put
 *  it up again at its new place, all in one go. It is handed on instead of
 *  starting over. Both calls belong in a layout effect: by the next one, what
 *  left the page has been paused. */
const between = new Map<string, Embed[]>();

export function takeEmbed(src: string, alt: string, baseFile: string): Embed {
  return between.get(`${baseFile}|${src}|${alt}`)?.pop() ?? embedObject(src, alt, baseFile);
}

export function leaveEmbed(embed: Embed, src: string, alt: string, baseFile: string): void {
  const key = `${baseFile}|${src}|${alt}`;
  const waiting = between.get(key) ?? [];
  between.set(key, [...waiting, embed]);
  queueMicrotask(() => {
    const left = between.get(key) ?? [];
    between.delete(key);
    for (const one of left) one.destroy();
  });
}

export function embedObject(src: string, alt: string, baseFile: string, opts: { height?: number | null; onSized?: () => void } = {}): Embed {
  const { file, link } = parts(src);
  const place = `${baseFile}|${src}`;
  const dom = document.createElement('span');
  dom.className = 'object-embed';
  if (opts.height) dom.style.minHeight = `${opts.height}px`;
  const name = document.createElement('span');
  name.className = 'object-embed-name';
  name.textContent = alt || basename(file);
  const host = document.createElement('span');
  dom.append(name, host);

  let gone = false;
  let shown: MountedObject | null = null;
  const sized = () => {
    dom.style.minHeight = '';
    opts.onSized?.();
  };
  invoke<string | null>('resolve_linked_file', { baseFile, src: file }).catch(() => null).then((path) => {
    if (gone) return;
    if (!path) {
      name.textContent = `${alt || file} (file not found)`;
      sized();
      return;
    }
    name.title = path;
    shown = mountObject(host, {
      path,
      state: { ...objectTypeFor(path)?.link?.read(link), ...placeOf(place) },
      remember: (patch) => keepPlace(place, patch),
      onSized: sized,
    });
  });
  return {
    dom,
    destroy: () => { gone = true; shown?.destroy(); dom.remove(); },
    sounding: () => shown?.playback()?.sounding() ?? false,
  };
}
