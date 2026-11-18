type Phone = { serial: string; identity?: string; state: string };
type Thumbnail = { identity: string; url: string; at: string };

// Thumbnails stay in this local Electron profile. Hardware identity prevents a
// reused wireless address from showing another phone's previous picture.
export function createPhoneGallery({ devices, changed }: { devices: () => Phone[]; changed: () => void }) {
  const storageKey = 'phone-thumbnails-v1';
  const thumbnails = new Map<string, Thumbnail>();
  const frames = new Map<string, string>();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    for (const item of Array.isArray(saved) ? saved.slice(-16) : [])
      if (
        /^[a-f0-9]{64}$/i.test(item?.identity) &&
        typeof item.url === 'string' &&
        item.url.startsWith('data:image/jpeg;base64,') &&
        item.url.length < 160000 &&
        typeof item.at === 'string'
      )
        thumbnails.set(item.identity, item);
  } catch {}
  const identity = (serial: string) =>
    devices().find((device) => device.serial === serial && device.state === 'device')?.identity;
  const key = (serial: string) => identity(serial) || serial;
  function remember(
    serial: string,
    source: HTMLImageElement | HTMLCanvasElement,
    at: string,
    boundIdentity?: string,
  ) {
    if (identity(serial) !== boundIdentity) return;
    const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
    const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
    if (!width || !height) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 216 / width, 480 / height);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
    const id = key(serial);
    thumbnails.delete(id);
    thumbnails.set(id, { identity: identity(serial) || '', url: canvas.toDataURL('image/jpeg', 0.76), at });
    while (thumbnails.size > 16) thumbnails.delete(thumbnails.keys().next().value!);
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify([...thumbnails.values()].filter((item) => /^[a-f0-9]{64}$/i.test(item.identity))),
      );
    } catch {}
    changed();
  }
  return {
    get(serial: string) {
      return thumbnails.get(key(serial));
    },
    video(serial: string, canvas: HTMLCanvasElement, boundIdentity?: string) {
      remember(serial, canvas, new Date().toISOString(), boundIdentity);
    },
    screen(screen: any) {
      if (!screen?.serial || !screen.data || !screen.capturedAt) return;
      // A retained host screen belongs to the hardware present when captured,
      // even if another phone subsequently reuses the same wireless address.
      if (identity(screen.serial) !== screen.identity) return;
      const id = key(screen.serial);
      const frame = screen.capturedAt + ':' + screen.data.length;
      if (frames.get(id) === frame) return;
      frames.set(id, frame);
      const boundIdentity = screen.identity;
      const image = new Image();
      image.onload = () => remember(screen.serial, image, screen.capturedAt, boundIdentity);
      image.src = `data:${screen.mimeType || 'image/png'};base64,${screen.data}`;
    },
  };
}
