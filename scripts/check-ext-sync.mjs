// Drift check for the four hand-synced extension lists (different axes,
// so no shared source — but their subset invariants must hold):
//   FILE_EXTS (Rust)        = what the trees show
//   CODE_EXTS (editorStore) = what parses as code
//   fileAssociations        = what the installer CLAIMS as a default
//   MV_OPENWITH (nsh hook)  = what it offers in Open-with without claiming
// Plus one SUBTRACTION from the first: SEARCH_SKIP_EXTS (search_commands.rs)
// = what the tree shows because it RENDERS rather than because it is text.
// The last two are deliberately different sets — see installer-hooks.nsh for
// why a contested extension gets the second and never the first.
// Invariants: CODE_EXTS ⊆ FILE_EXTS; viewer exts ∈ FILE_EXTS;
//             every fileAssociation ext ∈ FILE_EXTS;
//             every open-with ext ∈ FILE_EXTS; claimed ⊆ open-with.
// FILE_EXTS and SEARCH_SKIP_EXTS live in the full app's backend
// (src-tauri/src/full/), which the public viewer does not have; without them
// the checks that compare against FILE_EXTS are skipped.
// Run: npm run check:exts
import { existsSync, readFileSync } from 'node:fs';

const at = (p) => new URL(`../${p}`, import.meta.url);
const read = (p) => readFileSync(at(p), 'utf8');
const readIfThere = (p) => (existsSync(at(p)) ? read(p) : null);
const fail = (msg) => { console.error(`check-ext-sync: ${msg}`); process.exitCode = 1; };

const rust = readIfThere('src-tauri/src/full/commands/workspace_commands.rs');
const rustBlock = rust?.match(/const FILE_EXTS[^=]*=\s*&\[([^\]]+)\]/s)?.[1];
if (rust && !rustBlock) throw new Error('FILE_EXTS not found in workspace_commands.rs');
// Without the full app's tree there is no FILE_EXTS, and every ext passes.
const fileExts = rustBlock
  ? new Set([...rustBlock.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]))
  : { has: () => true, size: 'no' };

const store = read('src/stores/editorStore.ts');
const storeBlock = store.match(/const CODE_EXTS = new Set\(\[([^\]]+)\]\)/s)?.[1];
if (!storeBlock) throw new Error('CODE_EXTS not found in editorStore.ts');
const codeExts = [...storeBlock.matchAll(/'([a-z0-9]+)'/g)].map((m) => m[1]);

const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
const assocExts = (conf.bundle?.fileAssociations ?? []).flatMap((a) => a.ext);

for (const e of codeExts) if (!fileExts.has(e)) fail(`CODE_EXTS '${e}' missing from FILE_EXTS`);
for (const e of ['pdf', 'html', 'htm']) if (!fileExts.has(e)) fail(`viewer ext '${e}' missing from FILE_EXTS`);
for (const e of assocExts) if (!fileExts.has(e) && e !== 'markdown') fail(`fileAssociation ext '${e}' missing from FILE_EXTS`);

const hook = read('src-tauri/installer-hooks.nsh');
const openWithExts = [...hook.matchAll(/^\s*!insertmacro MV_OPENWITH\s+"([a-z0-9]+)"/gm)].map((m) => m[1]);
for (const e of openWithExts) if (!fileExts.has(e) && e !== 'markdown') fail(`MV_OPENWITH ext '${e}' missing from FILE_EXTS`);
// A type we claim as the default but never offer in Open-with would be
// unreachable the moment anything else won the default — the exact state the
// hook was written to fix for .md.
for (const e of assocExts) if (!openWithExts.includes(e)) fail(`claimed ext '${e}' has no MV_OPENWITH entry in installer-hooks.nsh`);

// Dropping an ext from fileAssociations stops the installer WRITING the legacy
// default; it does not remove one an earlier version already wrote. So every
// ext we offer but no longer claim needs an MV_RELEASE to give it back —
// measured: without it, .json/.txt/.pdf/.html stayed claimed across an upgrade.
const releasedExts = [...hook.matchAll(/^\s*!insertmacro MV_RELEASE\s+"([a-z0-9]+)"/gm)].map((m) => m[1]);
for (const e of openWithExts) {
  if (assocExts.includes(e)) continue;
  if (!releasedExts.includes(e)) fail(`ext '${e}' is offered but not claimed, and has no MV_RELEASE to give back a legacy default`);
}
for (const e of releasedExts) if (assocExts.includes(e)) fail(`ext '${e}' is both claimed and released — the hook would undo the installer`);

// And the mirror at uninstall. APP_ASSOCIATE backs up the CURRENT default every
// install, so a reinstall backs up our own ProgID; APP_UNASSOCIATE then restores
// a value naming a ProgID it just deleted. Measured: after a real uninstall all
// five claimed exts pointed at ProgIDs that no longer existed. Every claimed ext
// must be handed back explicitly.
const unclaimedExts = [...hook.matchAll(/^\s*!insertmacro MV_UNCLAIM\s+"([a-z0-9]+)"/gm)].map((m) => m[1]);
for (const e of assocExts) if (!unclaimedExts.includes(e)) fail(`claimed ext '${e}' has no MV_UNCLAIM — uninstall would leave it pointing at a deleted ProgID`);

// The content scan walks FILE_EXTS minus its own skip list — a SUBTRACTION,
// not a fifth parallel list. An entry that names nothing in FILE_EXTS is
// therefore dead: it reads as "we thought about this type" while the scan was
// never going to reach it, and the day it joins FILE_EXTS it gets scanned as
// text with nobody the wiser.
const search = readIfThere('src-tauri/src/full/commands/search_commands.rs') ?? 'const SEARCH_SKIP_EXTS: &[&str] = &[ ];'; // the viewer has no workspace search
const searchBlock = search.match(/const SEARCH_SKIP_EXTS[^=]*=\s*&\[([^\]]+)\]/s)?.[1];
if (!searchBlock) throw new Error('SEARCH_SKIP_EXTS not found in search_commands.rs');
const scanSkipExts = [...searchBlock.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]);
for (const e of scanSkipExts) if (!fileExts.has(e)) fail(`SEARCH_SKIP_EXTS '${e}' is not in FILE_EXTS — the scan never reaches it, so the exclusion is dead`);

// Object types name their files in one JSON that both sides read, so there is
// nothing to keep in step but this: every kind in it has an entry, and no
// extension stands for two things.
const objectExts = JSON.parse(read('src/lib/object-exts.json'));
const types = read('src/lib/object-types.ts');
const seen = new Map();
for (const [kind, exts] of Object.entries(objectExts)) {
  if (!types.includes(`EXTS.${kind},`)) fail(`object-exts.json names '${kind}', which has no entry in object-types.ts`);
  for (const e of exts) {
    if (seen.has(e)) fail(`'${e}' is claimed by both '${seen.get(e)}' and '${kind}' in object-exts.json`);
    if (codeExts.includes(e)) fail(`'${e}' is both code and '${kind}'`);
    seen.set(e, kind);
  }
}

if (process.exitCode !== 1) console.log(`check-ext-sync: OK (${fileExts.size} tree exts, ${codeExts.length} code exts, ${assocExts.length} claimed, ${openWithExts.length} open-with, ${scanSkipExts.length} scan-skipped, ${seen.size} object exts)`);
