// The public/private split floor.
//
// Code under any `full/` folder belongs to the private full app and is left
// out of the public export. Everything else is shared and must build on its
// own, so no file outside a `full/` folder may import from one. The full app
// reaches into shared code; shared code reaches the full app only through
// the seams it offers (src/lib/content-filters.ts, link-targets.ts,
// document-events.ts, app-parts.ts).
//
// Runs in `npm run build` and the pre-commit hook. Exits 1 on a violation.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const inFull = (rel) => /(^|\/)full\//.test(rel);

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel);
    else if (/\.(tsx?|mts|css)$/.test(e.name)) files.push(rel);
  }
})('src');

const spec = /(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|@import\s+['"]([^'"]+)['"]/g;
const bad = [];
for (const rel of files) {
  if (inFull(rel)) continue;
  const src = fs.readFileSync(path.join(root, rel), 'utf8');
  for (const m of src.matchAll(spec)) {
    const s = m[1] ?? m[2] ?? m[3];
    if (!s.startsWith('.') && !s.startsWith('/')) continue;
    const target = s.startsWith('/') ? s.slice(1) : path.posix.join(path.posix.dirname(rel), s);
    if (inFull(path.posix.normalize(target))) bad.push(`${rel}: imports ${s}`);
  }
}

if (bad.length) {
  console.error('check-split: shared code imports from a full/ folder (private):');
  for (const b of bad) console.error(`  ${b}`);
  process.exit(1);
}
console.log(`check-split: OK (${files.filter((f) => !inFull(f)).length} shared files)`);
