// One wikilink parser, one resolver.
//
// Three parsers and two resolvers existed before this module, and they
// disagreed: the editor's live preview and the preview pane used the same
// regex written out twice, the Rust backlink scanner used lowercase substring
// matching, and only ONE of the two resolvers had the tolerant
// spaces-hyphens-underscores fallback — so the preview could not open a link
// the editor resolved fine.
//
// Renaming a note rewrites these links, which turns the disagreement from a
// cosmetic inconsistency into a correctness problem: whatever decides that
// `[[some note]]` points at `some-note.md` has to be the same code that
// decides what to rewrite, or the rewrite edits links the app cannot follow
// and skips links it can.

import type { MarkdownFileEntry } from './types';

/**
 * `[[target]]`, `[[target|alias]]`, `[[target#heading]]`.
 *
 * Kept as a SOURCE string rather than a RegExp literal because `exec` with
 * `/g` carries `lastIndex` between calls — every pass builds its own.
 */
export const WIKILINK_RE_SRC = '\\[\\[([^\\]|]+)(?:\\|([^\\]]+))?\\]\\]';

/** A fresh matcher. Never share one across passes. */
export function wikilinkRe(): RegExp {
  return new RegExp(WIKILINK_RE_SRC, 'g');
}

export interface WikilinkMatch {
  /** Offset of the opening `[[`. */
  from: number;
  /** Offset just past the closing `]]`. */
  to: number;
  /** Target verbatim, which may still carry a `#heading`. */
  target: string;
  /** Display text after `|`, or null when the link has none. */
  alias: string | null;
  /** Target with any `#heading` and surrounding space removed — the part that
   *  names a file, and the only part a rename rewrites. */
  stem: string;
  /** Offsets of `stem` itself, so a rewrite replaces the name without having
   *  to reassemble the alias and heading around it. */
  stemFrom: number;
  stemTo: number;
}

/**
 * Every wikilink in `text`, in document order.
 *
 * Offsets are JS string indices (UTF-16 code units), NOT the byte offsets the
 * Rust scanner reports. The two never mix: byte offsets are applied in Rust
 * against a file, these are applied in TS against a buffer.
 *
 * No fence or inline-code awareness — the one caller is the unsaved-buffer
 * rewrite, which is re-finding links in a file the backend scan already
 * cleared. Anything scanning fresh content should use the Rust side.
 */
export function scanWikilinks(text: string): WikilinkMatch[] {
  const re = wikilinkRe();
  const out: WikilinkMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const from = m.index;
    const rawTarget = m[1];
    // The stem stops at '#'. Measure the leading space trim() drops, or
    // `[[ note ]]` rewrites one character to the left of its own name.
    const beforeHash = rawTarget.split('#')[0];
    const lead = beforeHash.length - beforeHash.trimStart().length;
    const stem = beforeHash.trim();
    const stemFrom = from + 2 + lead;
    out.push({
      from,
      to: from + m[0].length,
      target: rawTarget.trim(),
      alias: m[2] !== undefined ? m[2] : null,
      stem,
      stemFrom,
      stemTo: stemFrom + stem.length,
    });
  }
  return out;
}

/**
 * Tolerant target normalizer: lowercase, drop `.md`, collapse runs of spaces,
 * underscores and hyphens to a single '-'. `[[Some Note]]`, `[[some-note]]`
 * and `[[Some_Note]]` all normalize alike, so any of them resolves to
 * `some-note.md`.
 */
export function wikiNormalize(s: string): string {
  return s.toLowerCase().replace(/\.md$/, '').replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '');
}

/** The file-naming part of a raw target: alias dropped, then heading. Accepts
 *  either a bare target or the whole inner text of a `[[...]]`. */
export function wikiStem(raw: string): string {
  return raw.split('|')[0].trim().split('#')[0].trim();
}

/**
 * Resolve a target against the workspace file list — exact stem first
 * (case-insensitive), then the tolerant normalized form.
 *
 * Takes the list rather than fetching it: the editor invokes
 * `list_markdown_files` per resolution while the preview reads the workspace
 * store's cached copy, and both should decide the same way regardless of
 * where the list came from.
 *
 * AMBIGUITY IS UNRESOLVED HERE, deliberately. Two folders can each hold a
 * `notes.md`; this returns the first, which is what click-to-open has always
 * done. A caller that cannot tolerate a guess — the rename rewriter — must
 * check the resolved path against the one it means and drop the mismatch,
 * rather than expecting a smarter answer from this function.
 */
export function resolveWikilink(
  target: string,
  files: MarkdownFileEntry[],
): MarkdownFileEntry | null {
  const base = wikiStem(target);
  if (!base) return null;
  const tl = base.toLowerCase();
  const exact = files.find((f) => f.title.toLowerCase() === tl);
  if (exact) return exact;
  const tn = wikiNormalize(base);
  return files.find((f) => wikiNormalize(f.title) === tn) ?? null;
}
