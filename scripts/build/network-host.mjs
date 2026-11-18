import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot, hash } from '../lib/layout.mjs';
import { goLicense } from '../lib/go-license.mjs';

const platform = process.argv.includes('--mac-arm64') ? 'darwin' : process.platform;
const arch = process.argv.includes('--mac-arm64') ? 'arm64' : process.arch;
const executable = platform === 'win32' ? 'kaka-network.exe' : 'kaka-network';
const output = path.join(projectRoot, '.cache/runtime', `${platform}-${arch}`, 'network');
const buildEnv = {
  ...process.env,
  GOOS: platform === 'win32' ? 'windows' : platform,
  GOARCH: arch === 'x64' ? 'amd64' : arch,
  CGO_ENABLED: '0',
};
const go =
  process.env.KAKA_GO ||
  (await fs.access(path.join(projectRoot, '.cache/tools/go/bin/go.exe')).then(
    () => path.join(projectRoot, '.cache/tools/go/bin/go.exe'),
    () => 'go',
  ));
await fs.mkdir(output, { recursive: true });
const licenseFile = path.join(output, 'LICENSE.gvisor');
await fs.chmod(licenseFile, 0o644).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});
await fs.writeFile(
  licenseFile,
  await fs.readFile(path.join(projectRoot, 'packages/network-host/LICENSE.gvisor')),
  { mode: 0o644 },
);
const result = spawnSync(
  go,
  ['build', '-trimpath', '-ldflags', '-s -w', '-o', path.join(output, executable), '.'],
  {
    cwd: path.join(projectRoot, 'packages/network-host'),
    stdio: 'inherit',
    windowsHide: true,
    env: buildEnv,
  },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
const goInfo = (argv) => {
  const info = spawnSync(go, argv, {
    cwd: path.join(projectRoot, 'packages/network-host'),
    encoding: 'utf8',
    windowsHide: true,
    env: buildEnv,
  });
  if (info.error || info.status !== 0) throw info.error || Error('Cannot collect native dependency licenses');
  return info.stdout.trim();
};
const notices = ['Go\n' + (await goLicense(goInfo(['env', 'GOROOT'])))];
const modules = new Set(
  goInfo(['list', '-deps', '-f', '{{with .Module}}{{if not .Main}}{{.Path}}|{{.Dir}}{{end}}{{end}}', '.'])
    .split(/\r?\n/)
    .filter(Boolean),
);
for (const module of modules) {
  const [name, directory] = module.split('|');
  const license = await fs.readFile(path.join(directory, 'LICENSE'), 'utf8');
  notices.push(name + '\n' + license);
}
await fs.writeFile(path.join(output, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n') + '\n');
await fs.writeFile(
  path.join(output, 'relay-build.json'),
  JSON.stringify(
    { platform, arch, sha256: hash(await fs.readFile(path.join(output, executable))) },
    null,
    2,
  ) + '\n',
);
console.log(`Built phone network relay: ${platform}-${arch}`);
