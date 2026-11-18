const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const redistribution = require('./redistribution-policy.cjs');

const version = '0.2.1-rc.5';
const sdkArgs = '...dshLaunch.nodeArgs,';
const nativeResolver = 'const addon = createRequire(import.meta.url)("node-addon-require-builtin");';

async function patch(modules, name, files, before, after) {
  const directory = path.join(modules, '@deepseek-ai', name);
  const metadata = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
  assert.equal(metadata.version, version, `Recheck the Electron compatibility patch for ${name}`);
  for (const relative of files) {
    const file = path.join(directory, relative);
    const contents = await fs.readFile(file, 'utf8');
    assert.equal(contents.split(before).length, 2, `Recheck the Electron compatibility patch in ${file}`);
    // Replace the output file without modifying any shared dependency cache.
    const staged = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(staged, contents.replace(before, after), { flag: 'wx' });
    try {
      await fs.rename(staged, file);
    } finally {
      await fs.rm(staged, { force: true });
    }
  }
}

module.exports = async function prepareDshElectron({ appOutDir, packager }) {
  if (packager.platform.nodeName === 'darwin') {
    const info = path.join(appOutDir, `${packager.appInfo.productFilename}.app/Contents/Info.plist`);
    const metadata = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', info]));
    for (const key of ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription'])
      if (Object.hasOwn(metadata, key)) execFileSync('/usr/bin/plutil', ['-remove', key, info]);
  }
  const app = path.join(packager.getResourcesDir(appOutDir), 'app');
  const modules = path.join(app, 'node_modules');
  const distribution = JSON.parse(await fs.readFile(path.join(app, 'dist/distribution.json'), 'utf8'));
  assert.ok(redistribution.disabledChannels.every((id) => distribution.disabledChannels?.includes(id)));
  assert.ok(redistribution.disabledQrLogins.every((id) => distribution.disabledQrLogins?.includes(id)));
  for (const name of redistribution.dependencies)
    await assert.rejects(
      fs.access(path.join(modules, name)),
      { code: 'ENOENT' },
      `Restricted dependency ${name}`,
    );
  await assert.rejects(fs.access(path.join(app, 'dist/runtime/node')), { code: 'ENOENT' });
  // The native addon only supports specific Electron builds. Expose the same
  // Node internals explicitly in the packaged DSH subprocess.
  await patch(
    modules,
    'dsh-sdk-client',
    ['lib/index.js'],
    sdkArgs,
    '...(process.versions.electron ? ["--expose-internals"] : []),\n\t\t\t' + sdkArgs,
  );
  await patch(
    modules,
    'dsh-app-boot',
    ['lib/index.js', 'lib/worker/profile-resolution-bootstrap.js'],
    nativeResolver,
    [
      'const require = createRequire(import.meta.url);',
      'const addon = process.versions.electron && process.execArgv.includes("--expose-internals")',
      '\t\t? { requireBuiltin: require }',
      '\t\t: require("node-addon-require-builtin");',
    ].join('\n\t'),
  );
};
