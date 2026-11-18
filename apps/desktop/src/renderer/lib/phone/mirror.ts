type MirrorFormat = {
  type: 'format';
  width: number;
  height: number;
  inputWidth?: number;
  inputHeight?: number;
};
type MirrorSample = { type: 'packet'; key: boolean; timestamp: number; bytes: Uint8Array };
export type MirrorEvent = { id: string; serial: string } & (MirrorFormat | MirrorSample | { type: 'ended' });
type EncodedFrame = { width: number; height: number; packets: MirrorSample[] };

function avcCodec(bytes: Uint8Array) {
  for (let i = 2; i + 4 < bytes.length; i++) {
    if (bytes[i - 2] !== 0 || bytes[i - 1] !== 0 || bytes[i] !== 1 || (bytes[i + 1] & 31) !== 7) continue;
    return (
      'avc1.' +
      Array.from(bytes.subarray(i + 2, i + 5), (part) => part.toString(16).padStart(2, '0')).join('')
    );
  }
}

export async function decodePhoneFrame({ width, height, packets }: EncodedFrame) {
  const codec = packets[0]?.key && avcCodec(packets[0].bytes);
  if (!codec || typeof VideoDecoder !== 'function') throw Error('Phone video frame unavailable');
  let latest: VideoFrame | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let rejectDecoder: (error: DOMException) => void;
  const decoderError = new Promise<never>((_, reject) => {
    rejectDecoder = reject;
  });
  const decoder = new VideoDecoder({
    output: (frame) => {
      latest?.close();
      latest = frame;
    },
    error: (error) => rejectDecoder(error),
  });
  try {
    decoder.configure({ codec, optimizeForLatency: true });
    for (const frame of packets) {
      decoder.decode(
        new EncodedVideoChunk({
          type: frame.key ? 'key' : 'delta',
          timestamp: frame.timestamp,
          data: frame.bytes,
        }),
      );
    }
    await Promise.race([
      decoder.flush(),
      decoderError,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('Phone video frame timed out')), 1700);
      }),
    ]);
    if (!latest || latest.displayWidth !== width || latest.displayHeight !== height)
      throw Error('Phone video size changed');
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d', { alpha: false })!.drawImage(latest, 0, 0);
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  } finally {
    clearTimeout(timeout);
    latest?.close();
    if (decoder.state !== 'closed') decoder.close();
  }
}

export class PhoneVideo {
  readonly canvas = document.createElement('canvas');
  readonly id = crypto.randomUUID();
  format?: MirrorFormat;
  hasPicture = false;
  running = true;
  private decoder?: VideoDecoder;
  private picture?: VideoFrame;
  private animation?: number;
  readonly serial: string;
  private readonly present: () => void;
  private readonly failed: () => void;

  constructor(serial: string, present: () => void, failed: () => void) {
    this.serial = serial;
    this.present = present;
    this.failed = failed;
    this.canvas.id = 'phone-video';
    this.canvas.setAttribute('role', 'img');
  }

  receive(frame: MirrorEvent) {
    if (!this.running || frame.id !== this.id || frame.serial !== this.serial) return;
    if (frame.type === 'ended') return this.failed();
    if (frame.type === 'format') {
      this.resetDecoder();
      this.format = frame;
      if (this.hasPicture) {
        this.hasPicture = false;
        this.present();
      }
      return;
    }
    if (!this.format) return;
    try {
      // A short IPC burst is normal. Resetting after only four queued packets
      // discards the next second of delta frames while waiting for a keyframe.
      if (this.decoder && this.decoder.decodeQueueSize >= 24) this.resetDecoder();
      if (!this.decoder) {
        if (!frame.key) return;
        const codec = avcCodec(frame.bytes);
        if (!codec) return;
        const decoder = new VideoDecoder({
          output: (picture) => {
            if (!this.running || this.decoder !== decoder) {
              picture.close();
              return;
            }
            this.picture?.close();
            this.picture = picture;
            if (this.animation === undefined) this.animation = requestAnimationFrame(() => this.paint());
          },
          error: () => {
            if (this.running && this.decoder === decoder) this.failed();
          },
        });
        decoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' });
        this.decoder = decoder;
      }
      this.decoder.decode(
        new EncodedVideoChunk({
          type: frame.key ? 'key' : 'delta',
          timestamp: frame.timestamp,
          data: frame.bytes,
        }),
      );
    } catch {
      this.failed();
    }
  }

  private paint() {
    this.animation = undefined;
    const picture = this.picture;
    this.picture = undefined;
    if (!picture) return;
    try {
      if (!this.running) return;
      const { displayWidth: width, displayHeight: height } = picture;
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      this.canvas.getContext('2d', { alpha: false })!.drawImage(picture, 0, 0, width, height);
      if (!this.hasPicture) {
        this.hasPicture = true;
        this.present();
      }
    } finally {
      picture.close();
    }
  }

  private resetDecoder() {
    if (this.animation !== undefined) cancelAnimationFrame(this.animation);
    this.animation = undefined;
    this.picture?.close();
    this.picture = undefined;
    if (this.decoder?.state !== 'closed') this.decoder?.close();
    this.decoder = undefined;
  }

  close() {
    this.running = false;
    this.resetDecoder();
  }
}
