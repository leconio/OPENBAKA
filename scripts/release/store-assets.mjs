import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

const root = path.resolve(import.meta.dirname, '../..');
const output = path.join(root, 'artifacts/qa/windows-store/submission/assets');
await fs.mkdir(output, { recursive: true });
const assets = [];
for (const language of ['en', 'zh-CN']) {
  const zh = language === 'zh-CN';
  for (const [kind, caption] of [
    [
      'conversation',
      zh
        ? '在对话中交代任务、查看结果并继续补充要求。界面使用演示数据。'
        : 'Describe tasks, review results, and continue the conversation. Demonstration data.',
    ],
    [
      'sharing',
      zh
        ? '查看模型会接收的数据，按需授权或撤回分享。显示的是演示模型。'
        : 'Review data shared with your chosen model and authorize or revoke access. Demonstration model.',
    ],
  ]) {
    const source = path.join(root, 'artifacts/qa/website/app-captures', `${language}-${kind}.png`);
    const file = path.join(output, `${language}-${kind}.png`);
    const raw = await fs.readFile(source);
    await sharp(raw).resize({ width: 1920, withoutEnlargement: true }).png().toFile(file);
    const info = await sharp(file).metadata();
    if (info.width < 1366 || info.height < 768) throw new Error(`Undersized Store image: ${file}`);
    assets.push({
      language,
      file: path.relative(root, file).replaceAll('\\', '/'),
      caption,
      width: info.width,
      height: info.height,
      sha256: crypto
        .createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
      origin:
        'Native verified 0.4.1 Windows app, isolated synthetic data. No live model call, phone operation, or private credentials.',
      sourceSha256: crypto.createHash('sha256').update(raw).digest('hex'),
    });
  }
}
for (const size of [300, 150, 71])
  await sharp(path.join(root, 'assets/brand/source/icon.png'))
    .resize(size, size)
    .png()
    .toFile(path.join(output, `app-tile-${size}.png`));
for (const [name, width, height, iconSize, iconTop, wordTop, wordWidth] of [
  ['poster', 720, 1080, 240, 170, 470, 480],
  ['box-art', 1080, 1080, 360, 130, 570, 720],
]) {
  const icon = await sharp(path.join(root, 'assets/brand/source/icon.png'))
    .resize(iconSize, iconSize)
    .png()
    .toBuffer();
  const wordmark = await sharp(path.join(root, 'assets/brand/source/wordmark.png'))
    .trim()
    .resize({ width: wordWidth, height: 150, fit: 'inside' })
    .png()
    .toBuffer({ resolveWithObject: true });
  await sharp({ create: { width, height, channels: 4, background: '#f7f7f7' } })
    .composite([
      { input: icon, top: iconTop, left: (width - iconSize) / 2 },
      { input: wordmark.data, top: wordTop, left: Math.round((width - wordmark.info.width) / 2) },
    ])
    .png()
    .toFile(path.join(output, `${name}.png`));
}
await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify(assets, null, 2) + '\n');
console.log(
  `Prepared ${assets.length} native localized screenshots, 3 icon sizes, and 2 approved-brand layouts.`,
);
