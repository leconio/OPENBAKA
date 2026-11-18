import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const phoneOcrAssets = {
  'det.onnx': {
    sha256: '4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae',
    source: 'onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx',
  },
  'rec.onnx': {
    sha256: '5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5',
    source: 'onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx',
  },
  'dict.txt': {
    sha256: 'd1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b',
    source: 'paddle/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile/ppocrv5_dict.txt',
  },
};

export const validPhoneOcrAsset = (name, bytes) =>
  createHash('sha256').update(bytes).digest('hex') === phoneOcrAssets[name]?.sha256;

export async function createPaddlePhoneOcr(directory) {
  const [ort, { PaddleOcrService, parseRecognitionDictionary }, { PNG }, assets] = await Promise.all([
    import('onnxruntime-node'),
    import('paddleocr'),
    import('pngjs'),
    Promise.all(
      Object.keys(phoneOcrAssets).map(async (name) => {
        const bytes = await readFile(path.join(directory, name));
        if (!validPhoneOcrAsset(name, bytes)) throw Error(`Invalid phone OCR asset: ${name}`);
        return bytes;
      }),
    ),
  ]);
  const [detection, recognition, dictionary] = assets;
  const cpu = {
    Tensor: ort.Tensor,
    InferenceSession: {
      create: (model) =>
        ort.InferenceSession.create(model, {
          executionProviders: ['cpu'],
          intraOpNumThreads: 4,
          interOpNumThreads: 1,
        }),
    },
  };
  const modelBuffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const engine = await PaddleOcrService.createInstance({
    ort: cpu,
    modelPreset: 'PP-OCRv5_mobile',
    detection: { modelBuffer: modelBuffer(detection), maxSideLength: 1280 },
    recognition: {
      modelBuffer: modelBuffer(recognition),
      charactersDictionary: parseRecognitionDictionary(dictionary.toString('utf8')),
    },
  });
  return async (bytes) => {
    const image = PNG.sync.read(bytes, { checkCRC: false });
    const rows = await engine.recognize(image);
    const lines = rows.map(({ text, confidence, box }) => ({
      text,
      confidence: confidence * 100,
      bbox: {
        x0: Math.max(0, box.x),
        y0: Math.max(0, box.y),
        x1: Math.min(image.width, box.x + box.width),
        y1: Math.min(image.height, box.y + box.height),
      },
    }));
    return [{ paragraphs: [{ lines }] }];
  };
}
