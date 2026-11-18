import { access, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { createPaddlePhoneOcr } from './phone-paddle-ocr.mjs';

const require = createRequire(import.meta.url);
const languages = ['eng', 'chi_sim', 'chi_tra'];
const models = fileURLToPath(new URL('../../../runtime/phone-ocr/', import.meta.url));
let initialization;

async function createTesseractPhoneOcr() {
  const { default: Tesseract } = await import('tesseract.js');
  const langPath = await mkdtemp(path.join(os.tmpdir(), 'kakabaka-ocr-'));
  try {
    await Promise.all(
      languages.map((code) => {
        const name = `${code}.traineddata.gz`;
        const source = path.dirname(require.resolve(`@tesseract.js-data/${code}`));
        return copyFile(path.join(source, '4.0.0_best_int', name), path.join(langPath, name));
      }),
    );
    const failure = Promise.withResolvers();
    const engine = await Promise.race([
      Tesseract.createWorker(languages, Tesseract.OEM.LSTM_ONLY, {
        langPath,
        cacheMethod: 'none',
        errorHandler: failure.reject,
      }),
      failure.promise,
    ]);
    await engine.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT });
    const recognize = async (bytes) => {
      const { data } = await engine.recognize(bytes, {}, { text: false, blocks: true });
      return data.blocks || [];
    };
    return { name: 'tesseract', recognize, close: () => engine.terminate() };
  } finally {
    await rm(langPath, { recursive: true, force: true });
  }
}

async function start() {
  try {
    await access(models);
    return { name: 'pp-ocrv5-mobile', recognize: await createPaddlePhoneOcr(models) };
  } catch (error) {
    const fallback = await createTesseractPhoneOcr();
    return { ...fallback, fallback: error.code === 'ENOENT' ? 'assets_missing' : 'paddle_initialization' };
  }
}

let tesseract;
let queue = Promise.resolve();
parentPort.on('message', (request) => {
  queue = queue.then(async () => {
    const { id, bytes } = request;
    try {
      const engine = await (initialization ||= start().catch((error) => {
        initialization = null;
        throw error;
      }));
      if (request.type === 'initialize') {
        parentPort.postMessage({ id, ready: true });
        return;
      }
      const frame = Buffer.from(bytes);
      try {
        const blocks = await engine.recognize(frame);
        parentPort.postMessage({ id, blocks, engine: engine.name, fallback: engine.fallback });
      } catch (error) {
        if (engine.name === 'tesseract') {
          initialization = null;
          await engine.close();
          throw error;
        }
        let fallback;
        try {
          fallback = await (tesseract ||= createTesseractPhoneOcr());
          const blocks = await fallback.recognize(frame);
          parentPort.postMessage({ id, blocks, engine: fallback.name, fallback: 'paddle_recognition' });
        } catch (error) {
          tesseract = null;
          await fallback?.close();
          throw error;
        }
      }
    } catch {
      parentPort.postMessage({ id, error: true });
    }
  });
});
