// Puts an object on screen, whatever kind it is, and keeps it right as the file
// behind it changes or goes. Plain DOM: see Viewer.

import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { objectTypeFor, type ObjectState, type ObjectView, type Viewer } from './object-types';

interface FileFacts { size: number; modified: number }

const factsOf = (path: string) => invoke<FileFacts | null>('file_facts', { path }).catch(() => null);

/** The address changes with the file, or the web engine would go on showing
 *  what it read before. */
const urlOf = (path: string, file: FileFacts) => `${convertFileSrc(path)}?v=${file.modified}-${file.size}`;

/** Everything on screen looks at its file again whenever it may have changed:
 *  on returning to the window, and when the folder being watched says so. */
const onScreen = new Set<() => void>();
let soon = 0;
export function initObjects(): void {
  const look = () => {
    window.clearTimeout(soon);
    soon = window.setTimeout(() => { for (const again of onScreen) again(); }, 400);
  };
  window.addEventListener('focus', look);
  listen('marvelous://tree-changed', look).catch((err) => console.error('Objects will not follow their files:', err));
}

export interface MountedObject {
  destroy: () => void;
  playback: () => ObjectView['playback'];
}

export interface MountOptions {
  path: string;
  state?: ObjectState;
  remember?: (patch: ObjectState) => void;
  /** How tall it was last time, kept free while it loads. */
  height?: number;
  onSized?: () => void;
}

export function mountObject(host: HTMLElement, opts: MountOptions): MountedObject {
  const { path } = opts;
  const type = objectTypeFor(path);
  let state = { ...opts.state };
  let view: ObjectView | null = null;
  let showing: string | null = null;
  let gone = false;
  let turn = 0;

  const clear = () => {
    view?.destroy();
    view = null;
    host.replaceChildren();
  };
  const sized = () => {
    host.style.minHeight = '';
    opts.onSized?.();
  };
  const say = (text: string, openable: boolean) => {
    clear();
    const box = document.createElement('div');
    box.className = 'object-message';
    const line = document.createElement('p');
    line.textContent = text;
    box.append(line);
    if (openable) {
      const button = document.createElement('button');
      button.textContent = 'Open in your own app';
      button.addEventListener('click', () => {
        invoke('open_path_default', { path }).catch((err) => { line.textContent = `It could not be opened: ${err}`; });
      });
      box.append(button);
    }
    host.append(box);
    sized();
  };

  const show = async () => {
    const mine = ++turn;
    const late = () => gone || mine !== turn;
    const file = await factsOf(path);
    if (late()) return;
    if (!file) {
      showing = null;
      say('This file is no longer there.', false);
      return;
    }
    const url = urlOf(path, file);
    if (url === showing) return;
    let viewer: Viewer;
    try {
      if (!type) throw new Error('unknown kind');
      viewer = await type.load();
    } catch {
      if (!late()) say('This cannot be shown here.', true);
      return;
    }
    if (late()) return;
    clear();
    showing = url;
    view = viewer.mount(host, {
      path,
      url,
      state,
      remember: (patch) => {
        state = { ...state, ...patch };
        opts.remember?.(patch);
      },
      ready: sized,
      fail: (why) => { if (!gone && showing === url) say(why, true); },
    });
  };

  host.classList.add('object-view');
  if (opts.height) host.style.minHeight = `${opts.height}px`;
  const again = () => void show();
  onScreen.add(again);
  again();

  return {
    destroy: () => { gone = true; onScreen.delete(again); clear(); },
    playback: () => view?.playback,
  };
}

/** A viewer and what it needs, for telling about a file without showing it. */
async function reach(path: string): Promise<{ viewer: Viewer; url: string } | null> {
  const type = objectTypeFor(path);
  const file = type && await factsOf(path);
  return file ? { viewer: await type.load(), url: urlOf(path, file) } : null;
}

/** A file the web engine cannot read never answers, so nobody waits for long. */
const within = <T,>(work: Promise<T>, otherwise: T) =>
  Promise.race([work.catch(() => otherwise), new Promise<T>((r) => window.setTimeout(() => r(otherwise), 5000))]);

/** What it needs: a picture of this size, where it has one, over this much of
 *  controls. Null for a file of no kind. */
export async function objectSize(path: string): Promise<{ width?: number; height?: number; bar: number } | null> {
  const found = await reach(path);
  if (!found) return null;
  const { width, height } = await within(found.viewer.facts(found.url), {});
  return { width, height, bar: found.viewer.bar ?? 0 };
}

/** The one line that stands for it. */
export async function objectStub(path: string): Promise<string | null> {
  const found = await reach(path);
  return found && found.viewer.stub(await within(found.viewer.facts(found.url), {}));
}

/** Its own words, or the one line when it has none. */
export async function objectText(path: string, state: ObjectState = {}): Promise<string | null> {
  const found = await reach(path);
  const text = await found?.viewer.text?.(found.url, state);
  return text?.trim() || objectStub(path);
}

export async function objectPicture(path: string, state: ObjectState = {}): Promise<Blob | null> {
  const found = await reach(path);
  return await found?.viewer.picture?.(found.url, state) ?? null;
}
