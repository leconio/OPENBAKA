const { execFile } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const codesign = '/usr/bin/codesign';
const hdiutil = '/usr/bin/hdiutil';

module.exports = async function finalizeMacDmg(context) {
  if (context.target?.name !== 'dmg') return;
  const { file, packager } = context;
  const match = /^\.(.+)\.staging\.dmg$/.exec(path.basename(file));
  if (!match) throw Error(`Expected an intermediate macOS disk image: ${file}`);
  const destination = path.join(path.dirname(file), `${match[1]}.dmg`);
  const temp = await fs.mkdtemp(path.join(path.dirname(file), '.dmg-compress-'));
  try {
    const certPrefix = path.join(temp, 'signer');
    await run(codesign, ['--verify', '--strict', file]);
    await run(codesign, ['--display', `--extract-certificates=${certPrefix}`, file]);
    const signer = new X509Certificate(await fs.readFile(`${certPrefix}0`));
    if (!signer.subject.includes('CN=Developer ID Application:')) {
      throw Error('The macOS disk image requires a Developer ID Application signature');
    }

    const compressed = path.join(temp, path.basename(destination));
    console.log('Compressing macOS disk image with LZMA');
    await run(hdiutil, ['convert', file, '-format', 'ULMO', '-o', compressed, '-quiet']);
    const { keychainFile } = await packager.codeSigningInfo.value;
    const identity = signer.fingerprint.replaceAll(':', '');
    const signArgs = [
      '--force',
      '--sign',
      identity,
      '--timestamp',
      '--identifier',
      `${packager.appInfo.id}.dmg`,
    ];
    if (keychainFile) signArgs.push('--keychain', keychainFile);
    await run(codesign, [...signArgs, compressed]);
    await run(codesign, ['--verify', '--strict', compressed]);
    await run(hdiutil, ['verify', '-quiet', compressed]);
    if (process.env.KAKA_DISTRIBUTION === '1') {
      const credentials = ['--keychain-profile', process.env.APPLE_KEYCHAIN_PROFILE];
      if (process.env.APPLE_KEYCHAIN) credentials.push('--keychain', process.env.APPLE_KEYCHAIN);
      console.log('Submitting the final compressed DMG for Apple notarization');
      const { stdout } = await run('/usr/bin/xcrun', [
        'notarytool',
        'submit',
        compressed,
        '--wait',
        '--timeout',
        '25m',
        '--output-format',
        'json',
        ...credentials,
      ]);
      const submission = JSON.parse(stdout);
      if (submission.status !== 'Accepted')
        throw new Error(`DMG notarization ${submission.status} (submission ${submission.id})`);
      await run('/usr/bin/xcrun', ['stapler', 'staple', compressed]);
      await run('/usr/bin/xcrun', ['stapler', 'validate', compressed]);
    }

    await fs.rename(compressed, destination);
    await fs.unlink(file);
    context.file = destination;
    context.safeArtifactName = path.basename(destination);
    console.log(`Signed macOS disk image: ${destination}`);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
};
