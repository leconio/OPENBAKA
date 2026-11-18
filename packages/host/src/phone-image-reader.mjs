import { createHash, randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { PNG } from 'pngjs';
import { t as tr } from '../../i18n/src/index.mjs';
import { formatObservation } from './android-observation.mjs';
import { readPhoneFocus } from './phone-observation.mjs';
import { phonePageChanged } from './phone-touch.mjs';

export const isImageRef = (ref) => typeof ref === 'string' && /^@v[0-9a-f]+_\d+$/.test(ref);

function imageTextElements(blocks, width, height, inputWidth, inputHeight) {
  const elements = [];
  for (const block of blocks || []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        const text = line.text.trim().replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, '$1');
        const { x0, y0, x1, y1 } = line.bbox;
        if (
          !text ||
          line.confidence < 65 ||
          ![x0, y0, x1, y1, line.confidence].every(Number.isFinite) ||
          x0 < 0 ||
          y0 < 0 ||
          x1 > width ||
          y1 > height ||
          x1 <= x0 ||
          y1 <= y0
        )
          continue;
        const x = Math.round((x0 * inputWidth) / width);
        const y = Math.round((y0 * inputHeight) / height);
        elements.push({
          type: 'VisualText',
          text: text.slice(0, 240),
          enabled: true,
          confidence: line.confidence,
          rect: {
            x,
            y,
            width: Math.max(1, Math.round((x1 * inputWidth) / width) - x),
            height: Math.max(1, Math.round((y1 * inputHeight) / height) - y),
          },
        });
        if (elements.length === 150) return elements;
      }
    }
  }
  return elements;
}

export class PhoneImageReader {
  constructor(device, capture) {
    Object.assign(this, { device, capture });
    this.snapshots = new Map();
    this.screenshots = new Map();
  }

  async frame(serial, signal, backend, expectedFocus) {
    signal?.throwIfAborted();
    const connection = this.device.connection(serial);
    const readFocus = () => readPhoneFocus(this.device, serial, signal);
    const before = await readFocus();
    if (!connection || before?.locked || (expectedFocus && before?.key !== expectedFocus))
      throw phonePageChanged();
    const screen = await this.capture(serial, signal, backend);
    const [after, size] = await Promise.all([
      readFocus(),
      this.device.shell(['wm', 'size'], { serial, signal, timeout: 4000 }),
    ]);
    signal?.throwIfAborted();
    if (this.device.connection(serial) !== connection || after?.key !== before?.key) throw phonePageChanged();
    const bytes = Buffer.from(screen.data, 'base64');
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
      throw Error(tr('host.phoneReturnValid'));
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    const dimensions = [...size.matchAll(/(\d+)x(\d+)/g)].at(-1)?.slice(1).map(Number);
    if (!dimensions || width < 1 || height < 1 || width * height > 16000000)
      throw Error(tr('host.phoneReturnValid'));
    const [w, h] = dimensions;
    const sameOrientation = width > height === w > h;
    const [inputWidth, inputHeight] = sameOrientation ? dimensions : [h, w];
    if (!inputHeight || Math.abs(width - (height * inputWidth) / inputHeight) > 10) throw phonePageChanged();
    const image = PNG.sync.read(bytes, { checkCRC: false });
    if (!hasVisiblePixels(image)) throw Error(tr('host.phoneReturnValid'));
    // The clock, battery and signal icons change independently of the app.
    // Keep those pixels out of the OCR cache key and all referenced text boxes.
    const statusRows = Math.round(height * 0.028);
    return {
      bytes,
      width,
      height,
      image,
      inputWidth,
      inputHeight,
      connection,
      statusRows,
      focus: before?.key || null,
      packageName: before?.packageName,
      window: before?.window,
      backend: screen.backend,
      capturedAt: screen.capturedAt,
      hash: createHash('sha256')
        .update(image.data.subarray(statusRows * width * 4))
        .digest('hex'),
    };
  }

  samePage(a, b) {
    return (
      a &&
      a.connection === b.connection &&
      a.hash === b.hash &&
      a.focus === b.focus &&
      a.width === b.width &&
      a.height === b.height &&
      a.inputWidth === b.inputWidth &&
      a.inputHeight === b.inputHeight &&
      a.backend === b.backend
    );
  }

  async read(task, serial, format, signal, expectedFocus, { backend } = {}) {
    if (format && !['text', 'json', 'raw'].includes(format)) throw Error(tr('common.invalidAction'));
    const frame = await this.frame(serial, signal, backend, expectedFocus);
    const snapshot = await this.observeFrame(task, serial, frame, signal);
    return {
      content: [
        {
          type: 'text',
          text: `${tr('host.phoneVisualObservation')}\n${formatObservation(snapshot, format === 'text' || !format ? 'text' : 'json')}`,
        },
      ],
      structuredContent: {
        uiSnapshot: {
          backend: 'image',
          capture: frame.backend,
          prefix: snapshot.prefix,
          packageName: frame.packageName,
        },
      },
    };
  }

  async observeFrame(task, serial, frame, signal) {
    this.screenshots.delete(serial);
    const previous = this.snapshots.get(serial);
    if (previous?.task === task && this.samePage(previous, frame)) return previous;
    const blocks = await this.recognize(frame.bytes, signal);
    signal?.throwIfAborted();
    if (this.device.connection(serial) !== frame.connection) throw phonePageChanged();
    const { bytes, image, ...metadata } = frame;
    const snapshot = {
      ...metadata,
      sourcePng: bytes,
      task,
      prefix: `@v${randomBytes(5).toString('hex')}`,
      settled: false,
      elements: imageTextElements(
        blocks,
        frame.width,
        frame.height,
        frame.inputWidth,
        frame.inputHeight,
      ).filter((element) => element.rect.y >= (frame.statusRows * frame.inputHeight) / frame.height),
    };
    this.snapshots.set(serial, snapshot);
    return snapshot;
  }

  observedSnapshot(task, serial, prefix) {
    const snapshot = this.snapshots.get(serial);
    if (
      snapshot?.task !== task ||
      snapshot.prefix !== prefix ||
      snapshot.connection !== this.device.connection(serial) ||
      !snapshot.window
    )
      return null;
    return { ...snapshot, mode: 'image', fingerprint: snapshot.hash, settled: true };
  }

  async textInRegion(frame, region, signal) {
    const x = Math.floor((region.x * frame.width) / frame.inputWidth);
    const y = Math.floor((region.y * frame.height) / frame.inputHeight);
    const width = Math.ceil(((region.x + region.width) * frame.width) / frame.inputWidth) - x;
    const height = Math.ceil(((region.y + region.height) * frame.height) / frame.inputHeight) - y;
    if (x < 0 || y < frame.statusRows || x + width > frame.width || y + height > frame.height)
      throw phonePageChanged();
    const crop = new PNG({ width, height });
    PNG.bitblt(frame.image, crop, x, y, width, height, 0, 0);
    const blocks = await this.recognize(PNG.sync.write(crop), signal);
    const elements = imageTextElements(blocks, width, height, width, height);
    return elements.length && elements.every((el) => el.confidence >= 80)
      ? elements.map((el) => el.text).join(' ')
      : '';
  }

  async resolve(task, serial, ref, signal, expectedFocus, { onRefresh } = {}) {
    const snapshot = this.snapshots.get(serial);
    const index = Number(ref.slice(ref.lastIndexOf('_') + 1)) - 1;
    const element = snapshot?.elements[index];
    if (snapshot?.task !== task || !element || ref !== `${snapshot.prefix}_${index + 1}`)
      throw phonePageChanged();
    if (element.confidence < 80) throw Error(tr('host.phoneVisualUncertain'));
    const current = await this.validateOrRefresh(
      task,
      serial,
      snapshot,
      element.rect,
      signal,
      expectedFocus,
      element,
      onRefresh,
    );
    return center(snapshot, current?.rect || element.rect);
  }

  async screenshot(task, serial, signal, expectedFocus) {
    const { bytes, image, ...frame } = await this.frame(serial, signal, 'adb', expectedFocus);
    this.snapshots.delete(serial);
    this.screenshots.set(serial, { ...frame, task, sourcePng: bytes });
    return { ...frame, data: bytes.toString('base64'), mimeType: 'image/png' };
  }

  async resolveCoordinates(task, serial, x, y, signal, expectedFocus, { onRefresh } = {}) {
    const number = (value) => (typeof value === 'string' && value.trim() ? Number(value) : value);
    x = number(x);
    y = number(y);
    const snapshot = this.screenshots.get(serial) || this.snapshots.get(serial);
    if (
      snapshot?.task !== task ||
      ![x, y].every(Number.isFinite) ||
      x < 0 ||
      y < 0 ||
      x >= snapshot.inputWidth ||
      y >= snapshot.inputHeight
    )
      throw phonePageChanged();
    const hits = onRefresh
      ? snapshot.elements?.filter(
          ({ rect }) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height,
        )
      : null;
    const element = hits?.length === 1 && hits[0].confidence >= 80 ? hits[0] : null;
    const current = await this.validateOrRefresh(
      task,
      serial,
      snapshot,
      { x: x - 20, y: y - 20, width: 40, height: 40 },
      signal,
      expectedFocus,
      element,
      onRefresh,
    );
    if (current) return center(snapshot, current.rect);
    return {
      x: Math.min(snapshot.inputWidth - 1, Math.round(x)),
      y: Math.min(snapshot.inputHeight - 1, Math.round(y)),
    };
  }

  async validateOrRefresh(task, serial, snapshot, rect, signal, expectedFocus, element, onRefresh) {
    const retry =
      onRefresh &&
      element &&
      snapshot.focus &&
      snapshot.elements.filter((candidate) => candidate.text === element.text).length === 1;
    const changed = await this.validateTarget(snapshot, serial, rect, signal, expectedFocus, retry);
    if (!changed) return null;
    const fresh = await this.observeFrame(task, serial, changed, signal);
    const targets = fresh.elements.filter((candidate) => candidate.text === element.text);
    if (targets.length !== 1 || targets[0].confidence < 80 || !overlap(element.rect, targets[0].rect))
      throw phonePageChanged();
    await this.validateTarget(fresh, serial, targets[0].rect, signal, expectedFocus);
    onRefresh();
    return targets[0];
  }

  async validateTarget(snapshot, serial, rect, signal, expectedFocus, retry = false) {
    const frame = await this.frame(serial, signal, 'adb', expectedFocus);
    if (this.samePage(snapshot, frame)) return;
    if (
      frame.connection !== snapshot.connection ||
      frame.inputWidth !== snapshot.inputWidth ||
      frame.inputHeight !== snapshot.inputHeight ||
      frame.focus !== snapshot.focus
    )
      throw phonePageChanged();
    if (snapshot.sourcePng && sameImageTarget(snapshot, frame, rect)) return;
    if (retry) return frame;
    throw phonePageChanged();
  }

  forget(serial) {
    if (serial === undefined) {
      this.snapshots.clear();
      this.screenshots.clear();
    } else {
      this.snapshots.delete(serial);
      this.screenshots.delete(serial);
    }
  }

  async recognize(bytes, signal) {
    signal?.throwIfAborted();
    const worker = (this.ocr ||= new Worker(new URL('./phone-ocr-worker.mjs', import.meta.url), {
      execArgv: [],
      stdout: true,
      stderr: true,
    }));
    worker.stdout.resume();
    worker.stderr.resume();
    const id = randomBytes(8).toString('hex');
    const { promise, resolve, reject } = Promise.withResolvers();
    const fail = () => reject(Error('Local phone OCR unavailable'));
    const receive = (reply) => {
      if (reply.id !== id) return;
      if (reply.error) fail();
      else resolve(reply.blocks);
    };
    const abort = () => reject(signal.reason);
    const timer = setTimeout(fail, 12000);
    worker.on('message', receive);
    worker.once('error', fail);
    worker.once('exit', fail);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      worker.postMessage({ id, bytes });
      return await promise;
    } catch (error) {
      if (this.ocr === worker) this.ocr = null;
      await worker.terminate();
      throw error;
    } finally {
      clearTimeout(timer);
      worker.off('message', receive);
      worker.off('error', fail);
      worker.off('exit', fail);
      signal?.removeEventListener('abort', abort);
    }
  }

  async close() {
    this.forget();
    const worker = this.ocr;
    this.ocr = null;
    await worker?.terminate();
  }
}

const overlap = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const center = (snapshot, { x, y, width, height }) => ({
  x: Math.min(snapshot.inputWidth - 1, x + Math.floor(width / 2)),
  y: Math.min(snapshot.inputHeight - 1, y + Math.floor(height / 2)),
});

function sameImageTarget(a, b, rect) {
  const first = PNG.sync.read(a.sourcePng, { checkCRC: false });
  const second = b.image;
  if (a.backend === 'adb' && a.width === b.width && a.height === b.height) {
    const xScale = a.width / a.inputWidth;
    const yScale = a.height / a.inputHeight;
    const left = Math.max(0, Math.floor((rect.x - 5) * xScale));
    const top = Math.max(0, Math.floor((rect.y - 5) * yScale));
    const right = Math.min(a.width, Math.ceil((rect.x + rect.width + 5) * xScale));
    const bottom = Math.min(a.height, Math.ceil((rect.y + rect.height + 5) * yScale));
    for (let y = top; y < bottom; y++) {
      const start = (y * a.width + left) * 4;
      const end = (y * a.width + right) * 4;
      if (!first.data.subarray(start, end).equals(second.data.subarray(start, end))) return false;
    }
    return true;
  }
  let difference = 0;
  let samples = 0;
  // Compare the target and its neighborhood at matching logical coordinates.
  // The stream is lossy, so expect small per-pixel differences from screencap.
  for (let row = -4; row < 20; row++) {
    for (let col = -4; col < 36; col++) {
      const x = (rect.x + (rect.width * (col + 0.5)) / 32) / a.inputWidth;
      const y = (rect.y + (rect.height * (row + 0.5)) / 16) / a.inputHeight;
      if (x < 0 || x >= 1 || y < 0 || y >= 1) continue;
      const start = (Math.floor(y * first.height) * first.width + Math.floor(x * first.width)) * 4;
      const end = (Math.floor(y * second.height) * second.width + Math.floor(x * second.width)) * 4;
      for (let channel = 0; channel < 3; channel++)
        difference += Math.abs(first.data[start + channel] - second.data[end + channel]);
      samples++;
    }
  }
  return samples > 0 && difference / (samples * 3) < 22;
}

function hasVisiblePixels(image) {
  for (let offset = 0; offset < image.data.length; offset += 4)
    if (image.data[offset] > 24 || image.data[offset + 1] > 24 || image.data[offset + 2] > 24) return true;
  return false;
}
