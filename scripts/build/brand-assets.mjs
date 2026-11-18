import fs from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';

// Packaging transforms only. Artwork and prompts live under assets/brand/.
function resize(source, size) {
  const result = new PNG({ width: size, height: size });
  const sx = source.width / size,
    sy = source.height / size;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let alpha = 0,
        area = 0;
      const rgb = [0, 0, 0];
      const left = x * sx,
        right = (x + 1) * sx,
        top = y * sy,
        bottom = (y + 1) * sy;
      for (let py = Math.floor(top); py < Math.ceil(bottom); py++)
        for (let px = Math.floor(left); px < Math.ceil(right); px++) {
          const weight =
            (Math.min(right, px + 1) - Math.max(left, px)) * (Math.min(bottom, py + 1) - Math.max(top, py));
          const index = (py * source.width + px) * 4,
            a = source.data[index + 3] / 255;
          area += weight;
          alpha += weight * a;
          for (let channel = 0; channel < 3; channel++)
            rgb[channel] += source.data[index + channel] * a * weight;
        }
      const index = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel++)
        result.data[index + channel] = alpha ? Math.round(rgb[channel] / alpha) : 0;
      result.data[index + 3] = Math.round((alpha / area) * 255);
    }
  return result;
}

function monogramMask(source) {
  // Keep the approved K silhouette. The original tile and its highlights are dark.
  const threshold = 48;
  const ink = (i) => Math.min(source.data[i], source.data[i + 1], source.data[i + 2]);
  let left = source.width,
    top = source.height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const i = (y * source.width + x) * 4;
      if (source.data[i + 3] < 16 || ink(i) <= threshold) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left) throw Error('Application icon has no visible K monogram');
  const width = right - left + 1,
    height = bottom - top + 1,
    size = Math.max(width, height);
  const mask = new PNG({ width: size, height: size });
  const offsetX = Math.floor((size - width) / 2),
    offsetY = Math.floor((size - height) / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = ((top + y) * source.width + left + x) * 4;
      const coverage = Math.max(0, Math.min(1, (ink(i) - threshold) / 96));
      mask.data[((y + offsetY) * size + x + offsetX) * 4 + 3] = Math.round(source.data[i + 3] * coverage);
    }
  }
  return mask;
}

function macAppIcon(mask) {
  const size = 1024,
    inset = 100,
    radius = 182,
    tile = 20;
  const icon = new PNG({ width: size, height: size });
  const corner = size / 2 - inset - radius;
  for (let y = inset; y < size - inset; y++) {
    for (let x = inset; x < size - inset; x++) {
      const dx = Math.max(0, Math.abs(x + 0.5 - size / 2) - corner);
      const dy = Math.max(0, Math.abs(y + 0.5 - size / 2) - corner);
      const coverage = Math.max(0, Math.min(1, radius + 0.5 - Math.hypot(dx, dy)));
      const i = (y * size + x) * 4;
      icon.data[i] = icon.data[i + 1] = icon.data[i + 2] = tile;
      icon.data[i + 3] = Math.round(255 * coverage);
    }
  }
  const mark = resize(mask, 528);
  const offset = (size - mark.width) / 2;
  for (let y = 0; y < mark.height; y++) {
    for (let x = 0; x < mark.width; x++) {
      const alpha = mark.data[(y * mark.width + x) * 4 + 3];
      const i = ((y + offset) * size + x + offset) * 4;
      icon.data[i] = icon.data[i + 1] = icon.data[i + 2] = tile + Math.round(((255 - tile) * alpha) / 255);
    }
  }
  return PNG.sync.write(icon);
}

function macStatusIcon(mask, size) {
  const icon = new PNG({ width: size, height: size });
  const mark = resize(mask, (size * 3) / 4);
  const offset = (size - mark.width) / 2;
  PNG.bitblt(mark, icon, 0, 0, mark.width, mark.height, offset, offset);
  return PNG.sync.write(icon);
}
function trimWordmark(source) {
  // Exclude near-transparent generation noise from optical bounds while
  // retaining eight pixels around visible lettering and its antialiasing.
  let left = source.width,
    top = source.height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < source.height; y++)
    for (let x = 0; x < source.width; x++) {
      if (source.data[(y * source.width + x) * 4 + 3] < 16) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  if (right < left) throw Error('Wordmark source has no visible pixels');
  left = Math.max(0, left - 8);
  top = Math.max(0, top - 8);
  right = Math.min(source.width - 1, right + 8);
  bottom = Math.min(source.height - 1, bottom + 8);
  const result = new PNG({ width: right - left + 1, height: bottom - top + 1 });
  PNG.bitblt(source, result, left, top, result.width, result.height, 0, 0);
  return PNG.sync.write(result);
}
function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + index * 16;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}
export async function buildBrandAssets(root = process.cwd()) {
  const source = PNG.sync.read(await fs.readFile(path.join(root, 'assets/brand/source/icon.png')));
  if (source.width !== source.height) throw Error('Application icon must be square');
  const images = [16, 24, 32, 48, 64, 128, 256].map((size) => ({
    size,
    png: PNG.sync.write(resize(source, size)),
  }));
  const icon = images.at(-1).png;
  const assets = path.join(root, 'dist/apps/desktop/resources');
  await fs.mkdir(assets, { recursive: true });
  await fs.writeFile(path.join(assets, 'icon.png'), icon);
  await fs.writeFile(path.join(assets, 'icon.ico'), ico(images));
  const storeAssets = path.join(assets, 'store');
  await fs.mkdir(storeAssets, { recursive: true });
  for (const [file, size] of [
    ['StoreLogo.png', 50],
    ['Square44x44Logo.png', 44],
    ['Square150x150Logo.png', 150],
  ])
    await fs.writeFile(path.join(storeAssets, file), PNG.sync.write(resize(source, size)));
  const mark = monogramMask(source);
  await fs.writeFile(path.join(assets, 'monogram.png'), PNG.sync.write(resize(mark, 192)));
  for (const file of ['breathe-light.gif', 'breathe-dark.gif'])
    await fs.copyFile(path.join(root, 'assets/brand/startup', file), path.join(assets, file));
  await fs.writeFile(path.join(assets, 'icon-mac.png'), macAppIcon(mark));
  await fs.writeFile(path.join(assets, 'StatusTemplate.png'), macStatusIcon(mark, 16));
  await fs.writeFile(path.join(assets, 'StatusTemplate@2x.png'), macStatusIcon(mark, 32));
  const wordmark = PNG.sync.read(await fs.readFile(path.join(root, 'assets/brand/source/wordmark.png')));
  await fs.writeFile(path.join(assets, 'wordmark.png'), trimWordmark(wordmark));
}
