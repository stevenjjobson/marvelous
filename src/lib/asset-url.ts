/**
 * Asset-protocol URL with real path hierarchy. convertFileSrc() packs the
 * whole Windows path into ONE encoded segment, so a relative `img.png`
 * inside a viewed HTML file resolves against the host root and 403s
 * (tauri #8733/#9779). Encoding per-segment preserves the URL hierarchy,
 * so relative subresources resolve to sibling asset URLs — each still
 * scope-checked server-side. Use for HTML viewer tabs; PDFs use
 * convertFileSrc (no relative-resource need).
 */
export function assetUrlForPath(path: string): string {
  return (
    'http://asset.localhost/' +
    path.split(/[\\/]/).filter(Boolean).map(encodeURIComponent).join('/')
  );
}
