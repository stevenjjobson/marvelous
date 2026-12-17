// The documents opened lately, for the screen that shows when none is open.

import { create } from 'zustand';
import { dirname, isInside, samePath } from '../lib/path';

export interface RecentDoc {
  path: string;
  /** The folder that was open, or the file's own when it was outside that. */
  folder: string;
  /** When it was last opened. */
  at: number;
}

interface RecentState {
  /** Newest first. */
  docs: RecentDoc[];
  introHidden: boolean;
  opened: (path: string, folder: string) => void;
  renamed: (from: string, to: string) => void;
  forget: (path: string) => void;
  setIntroHidden: (hidden: boolean) => void;
}

const DOCS_KEY = 'marvelous-recent-documents';
const INTRO_KEY = 'marvelous-intro-hidden';
/** For each folder, so a busy one cannot push a quiet one out. */
const PER_FOLDER = 20;
const IN_ALL = 400;

function stored(): RecentDoc[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(DOCS_KEY) ?? '[]');
    return Array.isArray(list)
      ? list.filter((d): d is RecentDoc => typeof d?.path === 'string' && typeof d.folder === 'string' && typeof d.at === 'number')
      : [];
  } catch {
    return [];
  }
}

export const useRecentStore = create<RecentState>((set, get) => {
  const put = (docs: RecentDoc[]) => {
    set({ docs });
    localStorage.setItem(DOCS_KEY, JSON.stringify(docs));
  };
  return {
    docs: stored(),
    introHidden: localStorage.getItem(INTRO_KEY) === 'true',

    opened: (path, folder) => {
      const docs = [{ path, folder, at: Date.now() }, ...get().docs.filter((d) => !samePath(d.path, path))];
      const mates = docs.filter((d) => samePath(d.folder, folder));
      const tooMany = new Set(mates.slice(PER_FOLDER));
      put(docs.filter((d) => !tooMany.has(d)).slice(0, IN_ALL));
    },
    renamed: (from, to) => {
      if (!get().docs.some((d) => samePath(d.path, from))) return;
      put(get().docs
        .filter((d) => !samePath(d.path, to) || samePath(d.path, from))
        .map((d) => (samePath(d.path, from) ? { ...d, path: to, folder: isInside(to, d.folder) ? d.folder : dirname(to) } : d)));
    },
    forget: (path) => put(get().docs.filter((d) => !samePath(d.path, path))),
    setIntroHidden: (introHidden) => {
      localStorage.setItem(INTRO_KEY, String(introHidden));
      set({ introHidden });
    },
  };
});

/** What was opened in one folder, wherever it was opened from. */
export const recentIn = (docs: RecentDoc[], folder: string): RecentDoc[] => docs.filter((d) => isInside(d.path, folder));

/** Every folder with something opened in it, the latest first. */
export function recentByFolder(docs: RecentDoc[]): { folder: string; docs: RecentDoc[] }[] {
  const groups: { folder: string; docs: RecentDoc[] }[] = [];
  for (const doc of docs) {
    const group = groups.find((g) => samePath(g.folder, doc.folder));
    if (group) group.docs.push(doc);
    else groups.push({ folder: doc.folder, docs: [doc] });
  }
  return groups;
}
