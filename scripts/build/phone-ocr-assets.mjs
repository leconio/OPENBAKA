import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { phoneOcrAssets, validPhoneOcrAsset } from '../../packages/host/src/phone-paddle-ocr.mjs';
import { buildRoot, projectRoot } from '../lib/layout.mjs';

const upstream = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/';

export async function stagePhoneOcr() {
  const cache = path.resolve(process.env.KAKA_PHONE_OCR_ASSETS || path.join(projectRoot, '.cache/phone-ocr'));
  const target = path.join(buildRoot, 'runtime/phone-ocr');
  await fs.mkdir(cache, { recursive: true });
  const assets = await Promise.all(
    Object.entries(phoneOcrAssets).map(async ([name, pin]) => {
      const file = path.join(cache, name);
      let bytes = await fs.readFile(file).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!bytes) {
        const response = await fetch(upstream + pin.source, { signal: AbortSignal.timeout(90000) });
        if (!response.ok) throw Error(`Phone OCR asset ${name}: HTTP ${response.status}`);
        bytes = Buffer.from(await response.arrayBuffer());
        if (!validPhoneOcrAsset(name, bytes)) throw Error(`Invalid phone OCR asset: ${name}`);
        const temporary = path.join(cache, randomUUID() + '.tmp');
        try {
          await fs.writeFile(temporary, bytes);
          await fs.rename(temporary, file);
        } finally {
          await fs.rm(temporary, { force: true });
        }
      }
      if (!validPhoneOcrAsset(name, bytes)) throw Error(`Invalid phone OCR asset: ${file}`);
      return [name, bytes];
    }),
  );
  await fs.mkdir(target, { recursive: true });
  await Promise.all([
    ...assets.map(([name, bytes]) => fs.writeFile(path.join(target, name), bytes)),
    fs.copyFile(path.join(projectRoot, 'config/phone-ocr.NOTICE'), path.join(target, 'NOTICE')),
    fs.copyFile(path.join(projectRoot, 'packages/network-host/LICENSE.gvisor'), path.join(target, 'LICENSE')),
  ]);
}
