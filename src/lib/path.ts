/** Last path component, tolerating both separators and trailing slashes.
 *  The single shared basename — don't inline new `split(/[\\/]/)` variants. */
export function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}
