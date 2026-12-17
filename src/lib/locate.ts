// Finding a piece of text in a document by its wording.
//
// "The second of three" has to mean the same one wherever it is counted: a line matches
// with its trailing space ignored, a single line may be part of a longer one,
// and several lines may begin and end part-way through theirs.

export interface Located {
  /** 0-based line the text starts on. */
  line: number;
  /** Offsets into `content`, whatever its line endings. */
  from: number;
  to: number;
  /** Where the text starts on this line, each time, when it is said there more
   *  than once. `from` is the first of them. */
  starts: number[];
}

export function locate(content: string, text: string): Located[] {
  const quote = text.replace(/^[\r\n]+|[\r\n]+$/g, '').split(/\r?\n/).map((l) => l.trimEnd());
  const n = quote.length;
  if (quote.every((l) => l === '')) return [];

  const starts: number[] = [];
  const lines: string[] = [];
  for (let at = 0; at <= content.length;) {
    const end = content.indexOf('\n', at);
    starts.push(at);
    lines.push(content.slice(at, end < 0 ? undefined : end).trimEnd());
    if (end < 0) break;
    at = end + 1;
  }

  const found: Located[] = [];
  for (let i = 0; i + n <= lines.length; i++) {
    if (n === 1) {
      const here: number[] = [];
      for (let col = lines[i].indexOf(quote[0]); col >= 0; col = lines[i].indexOf(quote[0], col + 1)) here.push(starts[i] + col);
      if (here.length > 0) found.push({ line: i, from: here[0], to: here[0] + quote[0].length, starts: here });
      continue;
    }
    const whole = lines[i].endsWith(quote[0])
      && lines[i + n - 1].startsWith(quote[n - 1])
      && quote.slice(1, -1).every((l, k) => lines[i + 1 + k] === l);
    if (whole) {
      const from = starts[i] + lines[i].length - quote[0].length;
      found.push({ line: i, from, to: starts[i + n - 1] + quote[n - 1].length, starts: [from] });
    }
  }
  return found;
}
