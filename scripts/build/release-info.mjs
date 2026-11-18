import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import prettier from 'prettier';

const root = path.resolve(import.meta.dirname, '../..');
const configPath = path.join(root, 'site/site.config.json');
const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
const check = process.argv.includes('--check');
if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(config.repository))
  throw Error('Set the GitHub repository as owner/name in site/site.config.json');

const info = {
  origin: config.origin,
  repository: config.repository,
  version: config.version,
  stage: config.stage,
  windows: config.windows,
  mac: config.mac,
  privacyRevision: config.privacyRevision,
  supportEmail: config.supportEmail,
  publisher: config.publisher,
};
const body = JSON.stringify(info, null, 2);
const prettierOptions = {
  ...(await prettier.resolveConfig(path.join(root, '.prettierrc.json'))),
  parser: 'babel',
};
const ownerFile = path.join(root, 'packages/p2p-host/owner-i18n.js');
const ownerSource = await fs.readFile(ownerFile, 'utf8');
const ownerMetadata =
  /(?<=\/\/ Begin generated site metadata\.[\r\n]+)[\s\S]*?(?=  \/\/ End generated site metadata\.)/;
if (!ownerMetadata.test(ownerSource)) throw Error('Missing generated site metadata markers in owner-i18n.js');
const ownerContent = await prettier.format(
  ownerSource.replace(
    ownerMetadata,
    '  const siteOrigin = ' +
      JSON.stringify(info.origin) +
      ';\n' +
      '  const siteRepository = ' +
      JSON.stringify('https://github.com/' + info.repository) +
      ';\n',
  ),
  prettierOptions,
);
const outputs = [
  {
    file: path.join(root, 'packages/shared/src/release-info.mjs'),
    content: await prettier.format(
      `// Generated from site/site.config.json by npm run release:info.\nexport const releaseInfo = Object.freeze(${body});\n`,
      prettierOptions,
    ),
  },
  {
    file: path.join(root, 'apps/desktop/src/main/release-info.cjs'),
    content: await prettier.format(
      `// Generated from site/site.config.json by npm run release:info.\nmodule.exports = Object.freeze(${body});\n`,
      prettierOptions,
    ),
  },
];

if (check) {
  const { releaseInfo } = await import(pathToFileURL(outputs[0].file).href);
  const desktop = createRequire(import.meta.url)(outputs[1].file);
  const stale = [
    ['packages/shared/src/release-info.mjs', releaseInfo],
    ['apps/desktop/src/main/release-info.cjs', desktop],
  ]
    .filter(([, value]) => JSON.stringify(value) !== JSON.stringify(info))
    .map(([file]) => file);
  if (ownerSource.replaceAll('\r\n', '\n') !== ownerContent) stale.push('packages/p2p-host/owner-i18n.js');
  if (stale.length) {
    console.error(`Release info is stale. Run npm run release:info:\n- ${stale.join('\n- ')}`);
    process.exit(1);
  }
  console.log('Release info matches site/site.config.json.');
} else {
  for (const output of outputs) {
    await fs.mkdir(path.dirname(output.file), { recursive: true });
    await fs.writeFile(output.file, output.content);
  }
  await fs.writeFile(ownerFile, ownerContent);
  console.log('Release info generated from site/site.config.json.');
}
