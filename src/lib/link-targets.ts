// The markdown files a wikilink can reach.
//
// Wikilink completion in the editor and link resolution in Preview both ask
// here. The app decides what the set is: the full app answers with every
// markdown file in the open workspace; the viewer, which has no workspace,
// answers with the files beside the open document. Until an app registers a
// source the set is empty and a wikilink resolves to nothing.
//
// The source is called on every lookup rather than copied, so it always
// answers from the app's current state.

import type { MarkdownFileEntry } from './types';

let source: () => MarkdownFileEntry[] = () => [];

export function setLinkTargets(get: () => MarkdownFileEntry[]): void {
  source = get;
}

export function linkTargets(): MarkdownFileEntry[] {
  return source();
}
