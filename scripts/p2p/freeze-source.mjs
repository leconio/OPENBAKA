import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { projectRoot as root } from '../lib/layout.mjs';
const sha = (b) => createHash('sha256').update(b).digest('hex');
function git(args) {
  const p = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  if (p.status) throw Error('Git source inventory failed');
  return p.stdout;
}
const names = [
  ...new Set(
    git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean),
  ),
].sort();
const files = {};
for (const name of names) {
  const content = await fs.readFile(path.join(root, name)).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  files[name] = content ? { sha256: sha(content), bytes: content.length } : { deleted: true };
}
const baseline = JSON.parse(await fs.readFile(path.join(root, '.devflow/baseline-files.json'), 'utf8'));
for (const [name, entry] of Object.entries(baseline))
  if (files[name]?.sha256 !== entry.sha256) throw Error('Captured pre-existing file was changed: ' + name);
const contentSHA256 = sha(JSON.stringify(files));
const verify = process.argv.find((x) => x.startsWith('--verify='))?.slice(9);
if (verify) {
  const prior = JSON.parse(await fs.readFile(verify, 'utf8'));
  if (prior.contentSHA256 !== contentSHA256) throw Error('Source changed after acceptance freeze');
  console.log(
    JSON.stringify({ verified: true, contentSHA256, preservedBaselineFiles: Object.keys(baseline).length }),
  );
} else {
  const dir = path.join(root, '.devflow/runs/p2p-' + new Date().toISOString().replaceAll(/[:.]/g, '-'));
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'source-manifest.json');
  const result = {
    at: new Date().toISOString(),
    head: git(['rev-parse', 'HEAD']).trim(),
    branch: git(['branch', '--show-current']).trim(),
    contentSHA256,
    preservedBaselineFiles: Object.keys(baseline).length,
    files,
  };
  await fs.writeFile(file, JSON.stringify(result, null, 2));
  await fs.writeFile(
    path.join(root, 'artifacts/p2p-evidence/current-source.json'),
    JSON.stringify({ manifest: file, contentSHA256 }, null, 2),
  );
  console.log(
    JSON.stringify({ manifest: file, contentSHA256, preservedBaselineFiles: result.preservedBaselineFiles }),
  );
}
