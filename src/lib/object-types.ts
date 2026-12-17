// The kinds of object there are. Documents and tabs ask this list what a
// file is and how to show it, and know nothing of any one kind themselves.
//
// The contract, which ForgeNTT shares, is its .spec/object-type-registry. To
// add a kind: write its viewer in components/objects, name its files in
// object-exts.json (which the backend reads too, for what the sidebar lists)
// and give it an entry here. If anything else has to change, what is missing
// is a part of the contract.

import { BookOpen, Film, Image, Music, type LucideIcon } from 'lucide-react';
import EXTS from './object-exts.json';

/** What an object remembers about itself: a place reached, a page turned to.
 *  It belongs to the object. The file behind it is never written. */
export type ObjectState = Record<string, unknown>;

export interface ObjectContext {
  path: string;
  /** Where the web engine can read the file. */
  url: string;
  state: ObjectState;
  remember: (patch: ObjectState) => void;
  /** Its size on screen is known. Until then its old one is kept free. */
  ready: () => void;
  /** It cannot be shown here after all. */
  fail: (why: string) => void;
}

/** One object on screen. */
export interface ObjectView {
  destroy: () => void;
  /** Absent for a kind with nothing to play. */
  playback?: {
    toggle: () => void;
    /** It is playing, and there is nothing to look at. */
    sounding: () => boolean;
  };
}

/** What can be told about a file without showing it. */
export interface ObjectFacts {
  /** Its own size, for a kind that has one. */
  width?: number;
  height?: number;
  length?: number;
  pages?: number;
}

/** How one kind is shown and put into words. Plain DOM, because React
 *  surfaces and the live editor (which is not React) both show them. */
export interface Viewer {
  mount: (host: HTMLElement, ctx: ObjectContext) => ObjectView;
  facts: (url: string) => Promise<ObjectFacts>;
  stub: (facts: ObjectFacts) => string;
  /** How tall its controls are, under whatever else it shows. */
  bar?: number;
  /** Its own words, for a copy. Without any, its stub has to do. */
  text?: (url: string, state: ObjectState) => Promise<string>;
  /** What it looks like, for a copy that can hold a picture. */
  picture?: (url: string, state: ObjectState) => Promise<Blob | null>;
}

export interface ObjectType {
  id: string;
  label: string;
  icon: LucideIcon;
  exts: readonly string[];
  /** Loaded when the first one is shown. */
  load: () => Promise<Viewer>;
  /** Which part of the file this object shows, in words: "page 3". */
  place?: (state: ObjectState) => string | undefined;
  /** The same as JSON Canvas and Obsidian write it: "#page=3". */
  link?: { write: (state: ObjectState) => string | undefined; read: (link: string) => ObjectState };
}

export const OBJECT_TYPES: readonly ObjectType[] = [
  {
    id: 'image',
    label: 'Image',
    icon: Image,
    exts: EXTS.image,
    load: () => import('../components/objects/image').then((m) => m.image),
  },
  {
    id: 'audio',
    label: 'Audio',
    icon: Music,
    exts: EXTS.audio,
    load: () => import('../components/objects/player').then((m) => m.audio),
  },
  {
    id: 'video',
    label: 'Video',
    icon: Film,
    exts: EXTS.video,
    load: () => import('../components/objects/player').then((m) => m.video),
  },
  {
    id: 'pdf',
    label: 'PDF',
    icon: BookOpen,
    exts: EXTS.pdf,
    load: () => import('../components/objects/pdf').then((m) => m.pdf),
    place: ({ page }) => `page ${page ?? 1}`,
    link: {
      write: ({ page }) => (page ? `#page=${page}` : undefined),
      read: (link) => {
        const page = Number(/[#&]page=(\d+)/.exec(link)?.[1]);
        return page ? { page } : {};
      },
    },
  },
];

const byExt = new Map(OBJECT_TYPES.flatMap((type) => type.exts.map((ext) => [ext, type] as const)));

/** What kind of object a file is, or null for a file like any other. */
export function objectTypeFor(path: string): ObjectType | null {
  return byExt.get(/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? '') ?? null;
}
