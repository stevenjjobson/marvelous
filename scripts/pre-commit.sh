#!/bin/sh
# Marvelous pre-commit floor — installed per-clone by `npm run hooks:install`
# (git hooks are not tree-resident; a fresh clone has no hooks until the
# installer runs).
#
# check-ext-sync is the floor: three extension lists are hand-synced on
# different axes with no shared source — FILE_EXTS in the Rust walker,
# CODE_EXTS in editorStore, fileAssociations in tauri.conf.json. Drift makes
# files silently vanish from the tree or open as the wrong kind.
#
# check-split keeps shared code from importing anything under a full/ folder,
# which holds the private full app and is left out of the public export.
#
# Anything under .claude/ is per-operator tooling, untracked and absent from a
# fresh clone, so those checks run only when present and never gate a cloner.
cd "$(git rev-parse --show-toplevel)"

rc=0
node scripts/check-ext-sync.mjs || rc=1
node scripts/check-split.mjs || rc=1
if [ -f .claude/scripts/skill-style-check.mjs ]; then
  node .claude/scripts/skill-style-check.mjs || rc=1
fi
exit $rc
