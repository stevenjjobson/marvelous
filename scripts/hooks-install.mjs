// Installs scripts/pre-commit.sh as .git/hooks/pre-commit.
//
// Per-clone: git hooks live outside the tree, so run `npm run hooks:install`
// once per machine/clone. Uninstall: delete .git/hooks/pre-commit.

import { copyFileSync, chmodSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const repoRoot = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
const gitDir = execSync('git rev-parse --git-dir', { cwd: repoRoot, encoding: 'utf8' }).trim();
const hooksDir = join(isAbsolute(gitDir) ? gitDir : join(repoRoot, gitDir), 'hooks');

mkdirSync(hooksDir, { recursive: true });
const dst = join(hooksDir, 'pre-commit');
copyFileSync(join(repoRoot, 'scripts', 'pre-commit.sh'), dst);
chmodSync(dst, 0o755);
console.log(`installed ${dst}`);
