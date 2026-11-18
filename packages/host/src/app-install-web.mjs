import https from 'node:https';
import http from 'node:http';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { InstallDownloads } from './app-install-download.mjs';

export const publicInstallAddress = (address, family) => isIP(address) === family;
export function installWebUrl(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol)) throw Error('Downloads use HTTP or HTTPS URLs.');
  url.hash = '';
  return url;
}
export async function publicInstallResponse(value, signal, visited = new Set()) {
  const url = installWebUrl(value);
  if (visited.has(url.href)) throw Error('Download redirect loop.');
  visited.add(url.href);
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({ address, family }) => !publicInstallAddress(address, family)))
    throw Error('Download host has no valid IP address.');
  const response = await new Promise((resolve, reject) => {
    const request = (url.protocol === 'http:' ? http : https).get(
      url,
      {
        signal,
        headers: { 'user-agent': 'OPENBAKA/0.4', 'accept-encoding': 'identity' },
        lookup: (_host, options, done) =>
          options.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family),
      },
      resolve,
    );
    request.on('error', reject);
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
    response.destroy();
    if (!response.headers.location) throw Error('Publisher redirect has no destination.');
    return publicInstallResponse(new URL(response.headers.location, url), signal, visited);
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.destroy();
    throw Error('Publisher returned HTTP ' + response.statusCode);
  }
  return { response, url };
}
const decode = (value) =>
  value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
export function installPage(html, url) {
  const links = [];
  for (const match of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const href = installWebUrl(new URL(decode(match[1]), url)).href;
      if (!links.some((l) => l.url === href))
        links.push({
          url: href,
          label: decode(match[2].replace(/<[^>]+>/g, ' '))
            .trim()
            .slice(0, 180),
        });
    } catch {}
  }
  const text = decode(
    html
      .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  )
    .trim()
    .slice(0, 12000);
  return {
    url: String(url),
    text,
    links: links
      .sort((a, b) => Number(/\.apk(?:\?|$)/i.test(b.url)) - Number(/\.apk(?:\?|$)/i.test(a.url)))
      .slice(0, 160),
  };
}
export class InstallWeb {
  constructor({ request = publicInstallResponse, downloadRoot } = {}) {
    this.request = request;
    this.pages = new WeakMap();
    this.downloads = new InstallDownloads({
      root: downloadRoot,
      request: (...args) => this.request(...args),
    });
  }
  initialize() {
    return this.downloads.initialize();
  }
  release(task) {
    return this.downloads.release(task);
  }
  close() {
    return this.downloads.close();
  }
  async read(task, value, signal) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    const { response, url } = await this.request(installWebUrl(value), bounded);
    if (/\.apk$/i.test(url.pathname)) {
      response.destroy();
      const page = {
        url: url.href,
        text: 'APK download link; verify its publisher and requested package before download.',
        links: [{ url: url.href, label: path.posix.basename(url.pathname) }],
      };
      this.remember(task, page);
      return page;
    }
    const chunks = [];
    let bytes = 0;
    try {
      for await (const part of response) {
        bytes += part.length;
        chunks.push(part);
      }
    } finally {
      response.destroy();
    }
    const page = installPage(Buffer.concat(chunks).toString('utf8'), url);
    this.remember(task, page);
    return page;
  }
  remember(task, page) {
    let links = this.pages.get(task);
    if (!links) this.pages.set(task, (links = new Set()));
    for (const link of page.links) links.add(link.url);
    while (links.size > 600) links.delete(links.values().next().value);
  }
  async download(task, value, signal, run) {
    const url = installWebUrl(value);
    return this.downloads.run(task, url, signal, run);
  }
}
