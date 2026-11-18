import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import crypto from 'node:crypto';

const root = path.resolve(import.meta.dirname, '../dist');
const config = JSON.parse(
  await fs.readFile(path.resolve(import.meta.dirname, '../site.config.json'), 'utf8'),
);
const origin = config.origin || 'http://127.0.0.1:4180';
async function files(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : path.join(dir, e.name))),
    )
  ).flat();
}
const all = await files(root),
  pages = all.filter((f) => f.endsWith('.html'));
const htmlByPath = new Map(
  await Promise.all(pages.map(async (file) => [file, await fs.readFile(file, 'utf8')])),
);
let links = 0,
  images = 0;
for (const [file, html] of htmlByPath) {
  const relative = path.relative(root, file).replaceAll('\\', '/');
  assert.equal((html.match(/<h1[> ]/g) || []).length, 1, `${relative}: one h1`);
  let headingLevel = 0;
  for (const heading of html.matchAll(/<h([1-6])(?:\s[^>]*)?>/g)) {
    const level = Number(heading[1]);
    assert(level <= headingLevel + 1, `${relative}: skipped heading level h${headingLevel} to h${level}`);
    headingLevel = level;
  }
  assert(html.includes('name="viewport"'), `${relative}: responsive viewport`);
  assert(html.includes('id="main"'), `${relative}: skip target`);
  assert(
    !/href=["'](?:#["']|javascript:|https:\/\/github\.com\/your-github-name\/OPENBAKA(?:\.git)?(?:\/|[?#"']))/i.test(
      html,
    ),
    `${relative}: no dead or private downloads`,
  );
  if (config.mac.downloadUrl && /^(?:zh\/)?download\/index\.html$/.test(relative)) {
    assert(html.includes(`href="${config.mac.downloadUrl}"`), `${relative}: configured Mac download`);
  }
  const scripts = [...html.matchAll(/<script(?![^>]*type="application\/ld\+json")[^>]*>/gi)];
  if (/(?:^|\/)docs\//.test(relative)) {
    assert.equal(scripts.length, 1, `${relative}: one local documentation enhancement`);
    assert.match(
      scripts[0][0],
      /^<script type="module" src="\/assets\/docs-(?:zh|en)\.[a-f0-9]{12}\.js">$/,
      `${relative}: local versioned module only`,
    );
    assert(
      html.includes('class="docs-nav-links"') && html.includes('id="docs-query"'),
      `${relative}: documentation navigation and search`,
    );
  } else assert.equal(scripts.length, 0, `${relative}: no executable marketing-page scripts`);
  assert(!/<form\b|style=/.test(html), `${relative}: no forms or inline CSS`);
  for (const match of html.matchAll(/(?:href|src)="([^"<>]+)"/g)) {
    const raw = match[1].replaceAll('&amp;', '&');
    if (/^(?:https?:|mailto:|data:)/.test(raw)) continue;
    const url = new URL(raw, `${origin}/${relative.replace(/index\.html$/, '')}`);
    let target = path.join(root, decodeURIComponent(url.pathname));
    if (url.pathname.endsWith('/')) target = path.join(target, 'index.html');
    assert(all.includes(target), `${relative}: broken link ${raw}`);
    links++;
    if (url.hash) {
      const targetHTML = htmlByPath.get(target);
      assert(targetHTML?.includes(`id="${url.hash.slice(1)}"`), `${relative}: missing anchor ${raw}`);
    }
  }
  for (const tag of html.matchAll(/<img\b[^>]+>/g)) {
    assert(/alt="[^"]*"/.test(tag[0]), `${relative}: image alt`);
    assert(/width="\d+"/.test(tag[0]) && /height="\d+"/.test(tag[0]), `${relative}: image size`);
    images++;
  }
  if (relative !== '404.html') {
    assert(html.includes(`rel="canonical" href="${origin}/`), `${relative}: canonical URL`);
    assert(
      html.includes('hreflang="en"') && html.includes('hreflang="zh-Hans"'),
      `${relative}: language alternatives`,
    );
  }
}
const sitemap = await fs.readFile(path.join(root, 'sitemap.xml'), 'utf8');
const localizedPages = pages.filter((file) => path.basename(file) !== '404.html');
assert.equal(
  (sitemap.match(/<loc>/g) || []).length,
  localizedPages.length,
  `all ${localizedPages.length} localized routes in sitemap`,
);
assert.equal(pages.length, localizedPages.length + 1, `${localizedPages.length} localized pages and 404`);
for (const locale of ['', 'zh/']) {
  const home = htmlByPath.get(path.join(root, locale, 'index.html'));
  const order = ['work', 'remote', 'automation', 'get'];
  let previous = -1;
  for (const id of order) {
    const offset = home.indexOf(`id="${id}"`);
    assert(offset > previous, `${locale || 'en'}: approved section order at ${id}`);
    previous = offset;
  }
}
for (const file of all.filter((f) => /\.(webp|png)$/.test(f))) {
  const info = await sharp(file).metadata();
  assert(info.width > 0 && info.height > 0, `valid image ${file}`);
}
for (const file of all.filter(
  (f) => /\.(?:css|js|png|webp)$/.test(f) && f.includes(`${path.sep}assets${path.sep}`),
)) {
  const digest = crypto
    .createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex')
    .slice(0, 12);
  assert(path.basename(file).includes(`.${digest}.`), `content-versioned resource ${file}`);
}
const headers = await fs.readFile(path.join(root, '_headers'), 'utf8');
assert(
  headers.includes("script-src 'self'") &&
    headers.includes("connect-src 'none'") &&
    headers.includes('X-Frame-Options: DENY'),
  'static-site security headers',
);
const bytes = (await Promise.all(all.map(async (file) => (await fs.stat(file)).size))).reduce(
  (a, b) => a + b,
  0,
);
console.log(
  JSON.stringify(
    {
      pages: pages.length,
      localLinks: links,
      imageElements: images,
      totalFiles: all.length,
      totalBytes: bytes,
      checks: 'passed',
    },
    null,
    2,
  ),
);
