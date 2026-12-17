// Audio and video: one player, with the app's own controls.

import type { ObjectFacts, Viewer } from '../../lib/object-types';

// Lucide's shapes, which its React package cannot give to plain DOM.
const SHAPES = {
  play: '<path d="m6 3 14 9-14 9z"/>',
  pause: '<path d="M7 4v16M17 4v16"/>',
  sound: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>',
  muted: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6M16 9l6 6"/>',
  full: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
};
const drawn = (shape: keyof typeof SHAPES) =>
  `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SHAPES[shape]}</svg>`;

/** Only one plays at a time, wherever it is. */
let playing: HTMLMediaElement | null = null;

export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const part = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${part(Math.floor(s / 60) % 60)}:${part(s % 60)}` : `${Math.floor(s / 60)}:${part(s % 60)}`;
}

/** Read what it is and how long. A recording made by a browser does not say,
 *  and only finds out by going to its end. */
function open(media: HTMLMediaElement, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    media.onerror = () => reject(new Error('unreadable'));
    media.onloadedmetadata = () => {
      if (media.duration !== Infinity) { resolve(); return; }
      media.ondurationchange = () => {
        if (media.duration === Infinity) return;
        media.ondurationchange = null;
        media.onseeked = () => { media.onseeked = null; resolve(); };
        media.currentTime = 0;
      };
      media.currentTime = Number.MAX_SAFE_INTEGER;
    };
    media.preload = 'metadata';
    media.src = url;
  });
}

/** Letting go of the element is not enough: it keeps the file open. */
function close(media: HTMLMediaElement): void {
  media.onerror = null;
  media.pause();
  media.removeAttribute('src');
  media.load();
}

const hasPicture = (media: HTMLMediaElement): media is HTMLVideoElement =>
  media instanceof HTMLVideoElement && media.videoWidth > 0;

function player(kind: 'audio' | 'video', label: string): Viewer {
  return {
    bar: 36,

    mount(host, ctx) {
      const media = document.createElement(kind);
      const box = document.createElement('div');
      box.className = 'object-player';
      const bar = document.createElement('div');
      bar.className = 'object-player-bar';
      const button = (title: string, run: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.addEventListener('click', run);
        b.title = title;
        return b;
      };
      const slider = (title: string, max: string, run: (value: number) => void) => {
        const s = document.createElement('input');
        s.type = 'range';
        s.max = max;
        s.step = 'any';
        s.setAttribute('aria-label', title);
        s.addEventListener('input', () => run(Number(s.value)));
        return s;
      };
      const toggle = () => {
        if (media.paused) media.play().catch(() => {});
        else media.pause();
      };
      const play = button('Play (Space)', toggle);
      const place = slider('Place', '0', (at) => { media.currentTime = at; tell(); });
      const time = document.createElement('span');
      const mute = button('Mute', () => { media.muted = !media.muted; });
      const volume = slider('Volume', '1', (to) => { media.muted = false; media.volume = to; });
      volume.className = 'object-player-volume';
      bar.append(play, place, time, mute, volume);
      if (kind === 'video') {
        const full = button('Fill the window', () => {
          if (document.fullscreenElement) void document.exitFullscreen();
          else box.requestFullscreen().catch(() => {});
        });
        full.innerHTML = drawn('full');
        bar.append(full);
        box.append(media);
      }
      box.append(bar);
      host.append(box);

      const set = (s: HTMLInputElement, value: number) => {
        s.value = String(value);
        s.style.setProperty('--filled', `${(100 * value) / (Number(s.max) || 1)}%`);
      };
      const tell = () => {
        set(place, media.currentTime);
        time.textContent = `${clock(media.currentTime)} / ${clock(media.duration || 0)}`;
      };
      const state = () => {
        play.innerHTML = drawn(media.paused ? 'play' : 'pause');
        play.title = media.paused ? 'Play (Space)' : 'Pause (Space)';
      };
      const loudness = () => {
        mute.innerHTML = drawn(media.muted || media.volume === 0 ? 'muted' : 'sound');
        mute.title = media.muted ? 'Unmute' : 'Mute';
        set(volume, media.muted ? 0 : media.volume);
      };
      let kept = typeof ctx.state.at === 'number' ? ctx.state.at : 0;
      const keep = () => {
        // At the end it starts over, so that is the place to come back to.
        kept = media.ended ? 0 : Math.round(media.currentTime * 10) / 10;
        ctx.remember({ at: kept });
      };
      if (typeof ctx.state.volume === 'number') media.volume = Math.min(1, Math.max(0, ctx.state.volume));
      state();
      loudness();
      tell();

      let opened = false;
      open(media, ctx.url).then(() => {
        // It can have sound that plays and a picture that does not.
        if (kind === 'video' && !hasPicture(media)) throw new Error('no picture');
        opened = true;
        media.onerror = () => ctx.fail(`This ${kind} stopped, and cannot go on here.`);
        place.max = String(media.duration);
        if (kept > 0 && kept < media.duration - 1) media.currentTime = kept;
        media.addEventListener('timeupdate', () => {
          tell();
          if (!media.paused && Math.abs(media.currentTime - kept) > 5) keep();
        });
        media.addEventListener('play', () => {
          if (playing !== media) playing?.pause();
          playing = media;
          state();
        });
        media.addEventListener('pause', () => { state(); keep(); });
        media.addEventListener('seeked', () => { tell(); if (media.paused) keep(); });
        media.addEventListener('volumechange', () => {
          loudness();
          if (!media.muted) ctx.remember({ volume: Math.round(media.volume * 100) / 100 });
        });
        tell();
        ctx.ready();
      }).catch(() => ctx.fail(`This ${kind} cannot be played here.`));

      return {
        destroy: () => {
          // Taken off the page, it may have been paused already without a word.
          if (opened && Math.abs(media.currentTime - kept) > 0.1) keep();
          if (playing === media) playing = null;
          close(media);
        },
        playback: { toggle, sounding: () => kind === 'audio' && !media.paused },
      };
    },

    facts: async (url) => {
      const media = document.createElement(kind);
      try {
        await open(media, url);
        return { length: media.duration, ...(hasPicture(media) ? { width: media.videoWidth, height: media.videoHeight } : {}) };
      } finally {
        close(media);
      }
    },

    stub: ({ length, width, height }: ObjectFacts) => {
      const facts = [length && clock(length), width && height && `${width} × ${height}`].filter(Boolean).join(', ');
      return facts ? `${label}: ${facts}` : label;
    },
  };
}

export const audio = player('audio', 'Audio');
export const video = player('video', 'Video');
