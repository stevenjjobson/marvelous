// Drift check for the three hand-synced extension lists (different axes,
// so no shared source — but their subset invariants must hold):
//   FILE_EXTS (Rust)        = what the trees show
//   CODE_EXTS (editorStore) = what parses as code
//   fileAssociations        = what the installer registers
// Invariants: CODE_EXTS ⊆ FILE_EXTS; viewer exts ∈ FILE_EXTS;
//             every fileAssociation ext ∈ FILE_EXTS.
// Run: npm run check:exts
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const fail = (msg) => { console.error(`check-ext-sync: ${msg}`); process.exitCode = 1; };

const rust = read('src-tauri/src/commands/workspace_commands.rs');
const rustBlock = rust.match(/const FILE_EXTS[^=]*=\s*&\[([^\]]+)\]/s)?.[1];
if (!rustBlock) throw new Error('FILE_EXTS not found in workspace_commands.rs');
const fileExts = new Set([...rustBlock.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]));

const store = read('src/stores/editorStore.ts');
const storeBlock = store.match(/const CODE_EXTS = new Set\(\[([^\]]+)\]\)/s)?.[1];
if (!storeBlock) throw new Error('CODE_EXTS not found in editorStore.ts');
const codeExts = [...storeBlock.matchAll(/'([a-z0-9]+)'/g)].map((m) => m[1]);

const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
const assocExts = (conf.bundle?.fileAssociations ?? []).flatMap((a) => a.ext);

for (const e of codeExts) if (!fileExts.has(e)) fail(`CODE_EXTS '${e}' missing from FILE_EXTS`);
for (const e of ['pdf', 'html', 'htm']) if (!fileExts.has(e)) fail(`viewer ext '${e}' missing from FILE_EXTS`);
for (const e of assocExts) if (!fileExts.has(e) && e !== 'markdown') fail(`fileAssociation ext '${e}' missing from FILE_EXTS`);

if (process.exitCode !== 1) console.log(`check-ext-sync: OK (${fileExts.size} tree exts, ${codeExts.length} code exts, ${assocExts.length} association exts)`);
