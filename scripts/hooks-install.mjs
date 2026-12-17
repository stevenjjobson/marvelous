// Installs scripts/pre-commit.sh as a git hook, and scripts/full/pre-push.sh
// where the full app's repository has it.
//
// Per-clone: git hooks live outside the tree, so run `npm run hooks:install`
// once per machine/clone. Uninstall: delete .git/hooks/pre-commit and pre-push.

import { copyFileSync, chmodSync, existsSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const repoRoot = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
const gitDir = execSync('git rev-parse --git-dir', { cwd: repoRoot, encoding: 'utf8' }).trim();
const hooksDir = join(isAbsolute(gitDir) ? gitDir : join(repoRoot, gitDir), 'hooks');

mkdirSync(hooksDir, { recursive: true });
for (const [hook, src] of [['pre-commit', 'scripts/pre-commit.sh'], ['pre-push', 'scripts/full/pre-push.sh']]) {
  if (!existsSync(join(repoRoot, src))) continue;
  const dst = join(hooksDir, hook);
  copyFileSync(join(repoRoot, src), dst);
  chmodSync(dst, 0o755);
  console.log(`installed ${dst}`);
}
