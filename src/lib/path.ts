// THE path comparison helpers. Four copies of "is this path inside that one"
// existed before this file collected them, and they disagreed on slash
// direction and trailing separators — which matters, because a path
// comparison that silently answers "no" is how a file operation misses state
// it was supposed to update.

/** Last path component, tolerating both separators and trailing slashes.
 *  The single shared basename — don't inline new `split(/[\\/]/)` variants. */
export function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

/** Everything above a path — its containing folder, without a trailing
 *  separator. Returns '' when there is nothing above it. */
export function dirname(p: string): string {
  const n = normalizePath(p);
  const cut = n.lastIndexOf('\\');
  return cut <= 0 ? '' : n.slice(0, cut);
}

/** Windows-normalised: forward slashes become backslashes, trailing
 *  separators are dropped. Paths reach the UI from the Rust walker, from
 *  list_dir, and from the OS file-association flow, and those three do not
 *  agree on slash direction. */
export function normalizePath(p: string): string {
  return p.replace(/\//g, '\\').replace(/\\+$/, '');
}

/** True when `path` sits inside `root`, or IS `root`.
 *
 *  Case-insensitive because Windows paths are, and separator-normalised
 *  because the callers are not. The `+ '\\'` on the prefix test is what stops
 *  `C:\notes-old` matching inside `C:\notes`. */
export function isInside(path: string, root: string): boolean {
  const r = normalizePath(root).toLowerCase();
  const p = normalizePath(path).toLowerCase();
  return p === r || p.startsWith(`${r}\\`);
}

/** True when two paths name the same thing. Same normalisation and same
 *  case-insensitivity as `isInside`, so the two cannot disagree about whether
 *  a path is inside a root but a different file from it. */
export function samePath(a: string, b: string): boolean {
  return normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase();
}

/** Display form of a path with the home directory collapsed to `~`.
 *
 *  Pure — `homeDir` is passed in rather than read from a store, so this stays
 *  a comparator-style helper and renders the raw path when home is not known
 *  yet instead of guessing at one. */
export function collapseHome(path: string, homeDir: string | null): string {
  const p = normalizePath(path);
  if (!homeDir) return p;
  const home = normalizePath(homeDir);
  return isInside(p, home) ? `~${p.slice(home.length)}` : p;
}

/** Join a folder and a name into a path, normalising the folder first. */
export function joinPath(dir: string, name: string): string {
  const d = normalizePath(dir);
  return d ? `${d}\\${name}` : name;
}
