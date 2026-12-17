// Document size, in the two units that mean something when you are deciding
// whether to open a file: how long it is, and roughly what it would cost to
// hand to a model.
//
// One estimator, because two would disagree. The status bar and the Ctrl+K
// results column describe the same files, and a reader who sees 2.1k in one
// place and 1.8k in the other learns only that the app is guessing.

/**
 * ESTIMATED token count. Deliberately approximate, and every render of it
 * carries a "~": an exact count needs the target model's own BPE vocabulary
 * and Marvelous ships no tokenizer.
 *
 * Blends the two standard approximations — ~4 chars per token and ~0.75 words
 * per token — by taking the larger, which tracks real BPE counts better than
 * either alone across prose and markdown. Code and tables are denser, so
 * chars/4 dominates there; flowing prose lands on the word ratio.
 */
export function estimateTokens(chars: number, words: number): number {
  return Math.max(Math.round(chars / 4), Math.round(words / 0.75));
}

/** The estimate for a piece of text in hand. */
export function countTokens(text: string): number {
  return estimateTokens(text.length, text.split(/[ \n\t\r]+/).filter(Boolean).length);
}

/** Thousands stay exact; past 10k there is rarely room for six digits of a
 *  number that is an estimate anyway. */
export function compactCount(n: number): string {
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString();
}
