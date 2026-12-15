// What links to a note, by kind.
//
// The kinds are kept apart because a rename treats them differently: it can
// repoint wikilinks, and leaves markdown links alone. One combined number
// could only disagree with the rename's.

import { invoke } from '@tauri-apps/api/core';
import { planLinkUpdate } from './link-update';
import type { Backlink } from './types';

export interface Backlinks {
  /** Exactly the notes a rename would offer to update. */
  wiki: Backlink[];
  markdown: Backlink[];
}

export async function loadBacklinks(path: string): Promise<Backlinks> {
  const [plan, markdown] = await Promise.all([
    planLinkUpdate(path),
    invoke<Backlink[]>('get_markdown_backlinks', { path }).catch(() => []),
  ]);
  return {
    wiki: plan.files.map((f) => ({
      path: f.path,
      title: f.title,
      context: (f.refs[0] ?? f.codeRefs[0]).context,
    })),
    markdown,
  };
}
