import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot, runtimeCache, walk, hash, relative } from '../lib/layout.mjs';
import { goLicense } from '../lib/go-license.mjs';

const source = path.join(projectRoot, 'packages/p2p-host');
export async function p2pSourceId() {
  const files = await Promise.all(
    (await walk(source)).map(async (file) => ({
      file: relative(file),
      sha256: hash(await fs.readFile(file)),
    })),
  );
  return hash(JSON.stringify(files));
}
export async function buildP2P() {
  const buildId = await p2pSourceId();
  const output = path.join(runtimeCache, 'p2p');
  await fs.mkdir(output, { recursive: true });
  const exe = process.platform === 'win32' ? 'kaka-p2p.exe' : 'kaka-p2p';
  const env = { ...process.env, CGO_ENABLED: '0' };
  const go = process.env.KAKA_GO || 'go';
  const run = (args) => {
    const r = spawnSync(go, args, { cwd: source, env, encoding: 'utf8', windowsHide: true });
    if (r.error || r.status !== 0) throw r.error || Error(r.stderr || 'P2P build failed');
    return r.stdout.trim();
  };
  run([
    'build',
    '-trimpath',
    '-ldflags',
    `-s -w -X main.buildID=${buildId}`,
    '-o',
    path.join(output, exe),
    '.',
  ]);
  const notices = [
    'Go\n' + (await goLicense(run(['env', 'GOROOT']))),
    await fs.readFile(path.join(source, 'NOTICE.NATMap'), 'utf8'),
  ];
  for (const entry of new Set(
    run(['list', '-deps', '-f', '{{with .Module}}{{if not .Main}}{{.Path}}|{{.Dir}}{{end}}{{end}}', '.'])
      .split(/\r?\n/)
      .filter(Boolean),
  )) {
    const [name, dir] = entry.split('|');
    const license = (await fs.readdir(dir)).find((file) => /^(LICENSE|COPYING)(\.|$)/i.test(file));
    if (!license) throw Error(`Missing native dependency license: ${name}`);
    notices.push(name + '\n' + (await fs.readFile(path.join(dir, license), 'utf8')));
  }
  await fs.writeFile(path.join(output, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n') + '\n');
  console.log(`Built P2P host: protocol 2, source ${buildId}`);
}
