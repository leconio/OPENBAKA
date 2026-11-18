import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { content } from '../src/content.mjs';
import { overview } from '../src/overview.mjs';
import { privacyPolicy } from '../../packages/shared/src/privacy-policy.mjs';
import { loadDocs, renderDoc, searchData } from '../src/docs.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const site = path.join(root, 'site');
const out = path.join(site, 'dist');
const config = JSON.parse(await fs.readFile(path.join(site, 'site.config.json'), 'utf8'));
const origin = config.origin || 'http://127.0.0.1:4180';
const repository = `https://github.com/${config.repository}`;
const supportUrl = `${repository}/issues`;
const supportLabel = config.supportEmail || 'GitHub Issues';
const appImages = Object.fromEntries(
  await Promise.all(
    ['en', 'zh'].map(async (locale) => [
      locale,
      await sharp(path.join(site, 'assets', `app-${locale}.webp`)).metadata(),
    ]),
  ),
);
const esc = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const route = (locale, slug = '') => `${locale === 'zh' ? '/zh' : ''}/${slug ? `${slug}/` : ''}`;
const arrow =
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>';
const supportLink = (locale, subject) =>
  config.supportEmail
    ? `mailto:${config.supportEmail}?subject=${encodeURIComponent(subject || `OPENBAKA ${locale === 'zh' ? '使用支持' : 'support'}`)}`
    : supportUrl;
const button = (text, href, secondary = false, language = '') =>
  `<a class="button${secondary ? ' secondary' : ''}" href="${esc(href)}"${language ? ` lang="${esc(language)}"` : ''}>${esc(text)}${arrow}</a>`;
const link = (text, href) => `<a class="text-link" href="${esc(href)}">${esc(text)}${arrow}</a>`;
const brand = (locale) =>
  `<a class="brand" href="${route(locale)}" aria-label="OPENBAKA ${locale === 'zh' ? '首页' : 'home'}"><img src="/assets/mark.png" width="34" height="34" alt=""><span>OPENBAKA</span></a>`;
const faq = (c) =>
  `<div class="faqs">${c.faqs.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div>`;
const guides = (locale, c, level = 3) =>
  `<div class="guide-list">${c.guideLinks
    .map(([slug, title, body]) => {
      const href = slug === 'share' ? route(locale, 'docs/remote') : route(locale, `guides/${slug}`);
      return `<a href="${href}"><h${level}>${esc(title)}</h${level}><p>${esc(body)}</p>${arrow}</a>`;
    })
    .join('')}</div>`;
const platforms = (c, level = 3) =>
  `<div class="platforms"><section class="platform"><h${level}>Windows</h${level}><p>${esc(c.windowsRequirement)}</p><p class="status">${esc(config.windows.downloadUrl || config.windows.storeId ? c.windowsStatus : c.sourceBuild)}</p></section><section class="platform"><h${level}>Mac</h${level}><p>${esc(c.macRequirement)}</p><p class="status">${esc(config.mac.downloadUrl ? c.macStatus : c.sourceBuild)}</p></section></div>`;
const lead = (title, intro, back) =>
  `<div class="wrap page-lead">${back || ''}<h1>${esc(title)}</h1><p>${esc(intro)}</p></div>`;
const contact = (locale, c) =>
  `<section class="contact"><div class="wrap"><div><h2>${esc(c.contactTitle)}</h2><p>${esc(c.contactBody)}</p></div>${button(c.contactAction, supportLink(locale))}</div></section>`;
const lines = (text) => esc(text).replace(/\n/g, '<br>');
const symbol = (name) => {
  const shapes = {
    list: '<path d="M9 6h11M9 12h11M9 18h11M3 6h1M3 12h1M3 18h1"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M10 18h4"/>',
    window: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 9h20M6 6.5h.01M9 6.5h.01"/>',
    hand: '<path d="m6 12 4 8h6l4-8-2-1-3 3V5a2 2 0 0 0-4 0v9l-2-3-3 1Z"/>',
    return: '<path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 0 0-10"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  };
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${shapes[name] || shapes.list}</svg>`;
};
const rows = (items, className = '') =>
  `<div class="feature-rows ${className}">${items.map(([t, b]) => `<div class="feature-row"><h3>${esc(t)}</h3><p>${esc(b)}</p></div>`).join('')}</div>`;
const footer = (locale, c) =>
  `<footer class="wrap site-footer"><div class="footer-top"><div>${brand(locale)}<p>${esc(c.footerNote)}</p></div><nav class="footer-links" aria-label="${locale === 'zh' ? '页尾导航' : 'Footer'}"><a href="${route(locale, 'download')}">${esc(c.download)}</a><a href="${route(locale, 'guides')}">${esc(c.guides)}</a><a href="${route(locale, 'support')}">${esc(c.support)}</a><a href="${route(locale, 'privacy')}">${esc(c.privacy)}</a><a href="${route(locale, 'app-facts')}">${esc(c.facts)}</a></nav></div><div class="footer-bottom"><p>© ${new Date().getUTCFullYear()} ${esc(config.publisher)}<a href="${esc(supportLink(locale))}">${esc(supportLabel)}</a></p></div></footer>`;

function document(locale, slug, title, description, body, options = {}) {
  const c = content[locale],
    url = `${origin}${route(locale, slug)}`;
  const isDoc = slug === 'docs' || slug.startsWith('docs/');
  const docsAssets = isDoc
    ? `<link rel="stylesheet" href="/assets/docs.css"><script type="module" src="/assets/docs-${locale}.js"></script>`
    : '';
  const bodyClass = slug === '' ? 'overview-page' : isDoc ? 'docs-page' : '';
  const o = overview[locale];
  const nav = [
    [`${route(locale)}#work`, o.navWork, false],
    [`${route(locale)}#remote`, o.navRemote, false],
    [route(locale, 'docs'), locale === 'zh' ? '使用文档' : 'Docs', isDoc || slug.split('/')[0] === 'guides'],
    [route(locale, 'download'), o.primary, slug === 'download'],
  ];
  const json = {
    '@context': 'https://schema.org',
    '@type': slug ? 'WebPage' : 'SoftwareApplication',
    name: slug ? `${title} — OPENBAKA` : 'OPENBAKA',
    url,
    description,
    inLanguage: c.lang,
    ...(!slug
      ? {
          applicationCategory: 'ProductivityApplication',
          operatingSystem: 'Windows 11, macOS 15+',
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
          author: { '@type': 'Person', name: config.publisher },
        }
      : {}),
  };
  return `<!doctype html>\n<html lang="${c.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${esc(title)}${title.includes('OPENBAKA') ? '' : ' — OPENBAKA'}</title><meta name="description" content="${esc(description)}"><meta name="theme-color" content="#f3f4ee" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#171b15" media="(prefers-color-scheme: dark)">${options.notFound ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${url}"><link rel="alternate" hreflang="en" href="${origin}${route('en', slug)}"><link rel="alternate" hreflang="zh-Hans" href="${origin}${route('zh', slug)}"><link rel="alternate" hreflang="x-default" href="${origin}${route('en', slug)}">`}<meta property="og:type" content="website"><meta property="og:site_name" content="OPENBAKA"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${url}"><meta property="og:locale" content="${locale === 'zh' ? 'zh_CN' : 'en_US'}"><meta property="og:image" content="${origin}/assets/social-${locale}.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><link rel="icon" href="/favicon.png" type="image/png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="stylesheet" href="/assets/style.css"><script type="application/ld+json">${JSON.stringify(json).replace(/</g, '\\u003c')}</script>${docsAssets}</head><body${bodyClass ? ` class="${bodyClass}"` : ''}><a class="skip" href="#main">${esc(c.skip)}</a><header class="wrap site-header">${brand(locale)}<nav class="main-nav" aria-label="${locale === 'zh' ? '主导航' : 'Main navigation'}">${nav.map(([href, t, current]) => `<a href="${href}"${current ? ' aria-current="page"' : ''}>${esc(t)}</a>`).join('')}</nav><a class="language" href="${route(locale === 'zh' ? 'en' : 'zh', options.notFound ? '' : slug)}" hreflang="${locale === 'zh' ? 'en' : 'zh-CN'}" lang="${locale === 'zh' ? 'en' : 'zh-CN'}">${esc(c.otherLang)}</a></header><main id="main" tabindex="-1">${body}</main>${footer(locale, c)}</body></html>\n`;
}
function home(locale, c) {
  const o = overview[locale];
  return `<section class="wrap opening"><div class="opening-top"><h1>${lines(o.headline)}</h1><div class="opening-offer"><p>${esc(o.intro)}</p><div class="actions">${button(o.primary, route(locale, 'download'))}${link(o.secondary, route(locale, 'guides/start'))}</div><p class="setup-note">${esc(o.setup)}</p></div></div><figure class="task-surface"><div class="task-brief"><p class="task-label">${esc(o.taskLabel)}</p><blockquote>${esc(o.taskPrompt)}</blockquote></div><ol class="work-sequence">${o.taskSteps.map(([t, b]) => `<li><strong>${esc(t)}</strong><span>${esc(b)}</span></li>`).join('')}</ol><figcaption>${esc(o.taskNote)}</figcaption></figure></section>
  <section class="wrap section batch-section" id="work"><div class="section-intro"><h2>${lines(o.batchTitle)}</h2><p>${esc(o.batchBody)}</p></div><div class="batch-detail">${rows(o.batchRows)}<figure class="product-view"><a class="desktop-product-image" href="/assets/app-${locale}.webp"><img src="/assets/app-${locale}.webp" alt="${esc(o.imageAlt)}" width="${appImages[locale].width}" height="${appImages[locale].height}" loading="lazy"></a><div class="mobile-product-excerpt"><strong>${esc(o.excerptTitle)}</strong><dl>${o.excerptRows.map(([t, b]) => `<div><dt>${esc(t)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl><p>${esc(o.excerptNote)}</p>${link(o.imageLink, `/assets/app-${locale}.webp`)}</div><figcaption>${esc(o.appCaption)}</figcaption></figure></div></section>
  <section class="remote-section section" id="remote"><div class="wrap"><div class="remote-intro"><h2>${lines(o.remoteTitle)}</h2><div><p>${esc(o.remoteBody)}</p>${link(o.remoteLink, route(locale, 'docs/remote'))}${link(o.shareLink, route(locale, 'docs/remote'))}</div></div><ol class="remote-route" aria-label="${esc(o.remoteDiagramLabel)}">${o.remoteDiagram.map((t, i) => `<li>${symbol(['list', 'window', 'hand', 'return'][i])}<span>${esc(t)}</span></li>`).join('')}</ol><div class="remote-details">${o.remoteSteps.map(([t, b]) => `<div><h3>${esc(t)}</h3><p>${esc(b)}</p></div>`).join('')}</div><p class="remote-note">${esc(o.remoteNote)}</p></div></section>
  <section class="wrap section automation-section" id="automation"><div class="section-intro"><h2>${lines(o.automationTitle)}</h2><p>${esc(o.automationBody)}</p></div>${rows(o.automationCards)}<p class="scenario-note">${esc(o.automationNote)}</p><div class="reading-links">${link(o.extendLink, route(locale, 'guides/workspace'))}${link(o.chooseLink, route(locale, 'guides/choose'))}</div></section>
  <section class="get-section section" id="get"><div class="wrap"><div class="section-intro"><h2>${lines(o.getTitle)}</h2><p>${esc(o.getBody)}</p></div>${platforms(c)}<p class="platform-note">${esc(c.availability)}</p><div class="privacy-line"><p>${esc(o.privacyLine)}</p>${link(c.privacyLink, route(locale, 'privacy'))}</div><div class="actions">${button(o.primary, route(locale, 'download'))}${link(o.secondary, route(locale, 'guides/start'))}</div></div></section><section class="wrap section faq-layout"><h2>${esc(o.faqTitle)}</h2>${faq(o)}</section>${contact(locale, c)}`;
}
function article(locale, c, title, intro, sections, extra = '') {
  return `${lead(title, intro)}<div class="wrap article-layout"><nav class="toc" aria-label="${locale === 'zh' ? '本页内容' : 'On this page'}">${sections.map(([h], i) => `<a href="#section-${i + 1}">${esc(h)}</a>`).join('')}</nav><article class="prose">${extra}${sections.map(([h, b], i) => `<section id="section-${i + 1}"><h2>${esc(h)}</h2><p>${esc(b)}</p></section>`).join('')}<div class="closing">${link(c.contactAction, supportLink(locale))}</div></article></div>`;
}

if (path.dirname(out) !== site || path.basename(out) !== 'dist')
  throw new Error('Website output must remain inside site/dist');
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(path.join(out, 'assets'), { recursive: true });
await fs.copyFile(path.join(site, 'src/worker.mjs'), path.join(out, '_worker.js'));
await fs.copyFile(path.join(site, 'src/style.css'), path.join(out, 'assets/style.css'));
await fs.copyFile(path.join(site, 'src/docs.css'), path.join(out, 'assets/docs.css'));
for (const name of ['app-en.webp', 'app-zh.webp', 'sharing-en.webp', 'sharing-zh.webp'])
  for (const suffix of ['', '.json'])
    await fs.copyFile(
      path.join(site, 'assets', `${name}${suffix}`),
      path.join(out, 'assets', `${name}${suffix}`),
    );
const brandSource = path.join(root, 'assets/brand/source/icon.png');
async function imageOrigin(relative, origin) {
  await fs.writeFile(path.join(out, `${relative}.json`), `${JSON.stringify({ prompt: origin }, null, 2)}\n`);
}
await sharp(brandSource).resize(96, 96).png().toFile(path.join(out, 'assets/mark.png'));
await sharp(brandSource).resize(48, 48).png().toFile(path.join(out, 'favicon.png'));
await sharp(brandSource).resize(180, 180).png().toFile(path.join(out, 'apple-touch-icon.png'));
for (const relative of ['assets/mark.png', 'favicon.png', 'apple-touch-icon.png'])
  await imageOrigin(
    relative,
    'Origin: Resized from the existing approved OPENBAKA application icon. Artwork preserved; generated by the static website builder, not AI image generation.',
  );
const mark = (await sharp(brandSource).resize(72, 72).png().toBuffer()).toString('base64');
for (const locale of ['en', 'zh']) {
  const titleLines = overview[locale].headline.split('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630"><rect width="1200" height="630" fill="#f3f4ee"/><image x="76" y="62" width="56" height="56" xlink:href="data:image/png;base64,${mark}"/><text x="150" y="103" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="35" font-weight="800" fill="#1b1e19">OPENBAKA</text><text x="76" y="270" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="78" font-weight="750" letter-spacing="-2" fill="#1b1e19"><tspan x="76">${esc(titleLines[0])}</tspan><tspan x="76" dy="100">${esc(titleLines[1])}</tspan></text><path d="M76 442H1124" stroke="#d4d8cc"/><text x="76" y="512" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="25" fill="#59683e">${esc(overview[locale].socialSubtitle)}</text><text x="76" y="563" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="20" fill="#5e655b">${esc(new URL(origin).hostname)}</text></svg>`;
  await sharp(Buffer.from(svg))
    .png()
    .toFile(path.join(out, `assets/social-${locale}.png`));
  await imageOrigin(
    `assets/social-${locale}.png`,
    `Origin: Code-rendered OPENBAKA ${locale} social preview using the existing approved application icon and website headline. Generated from the SVG template in the static website builder; not AI image generation.`,
  );
}
const urls = [];
async function writePage(locale, slug, title, description, body) {
  const dir = path.join(out, route(locale, slug).slice(1));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'index.html'), document(locale, slug, title, description, body));
  urls.push(`${origin}${route(locale, slug)}`);
}
for (const locale of ['en', 'zh']) {
  const docs = await loadDocs(locale);
  const client = await fs.readFile(path.join(site, 'src/docs-client.js'), 'utf8');
  await fs.writeFile(
    path.join(out, 'assets', `docs-${locale}.js`),
    `const docsSearchData = ${JSON.stringify(searchData(docs, locale)).replaceAll('<', '\\u003c')};\n${client}`,
  );
  for (const doc of docs)
    await writePage(
      locale,
      doc.slug === 'index' ? 'docs' : `docs/${doc.slug}`,
      doc.title,
      doc.description,
      renderDoc(doc, docs, locale, config.version),
    );
  const c = {
    ...content[locale],
    faqs: overview[locale].faqs,
    guideLinks: [
      ...content[locale].guideLinks,
      ...['examples', 'remote', 'choose'].map((slug) => [
        slug,
        overview[locale].docs[slug].title,
        overview[locale].docs[slug].intro,
      ]),
    ],
  };
  await writePage(locale, '', overview[locale].title, overview[locale].description, home(locale, c));
  const macDownload = config.mac.downloadUrl ? button(c.macDownload, config.mac.downloadUrl) : '';
  await writePage(
    locale,
    'download',
    c.downloadTitle,
    c.downloadIntro,
    `${lead(c.downloadTitle, c.downloadIntro)}<div class="wrap page-content">${platforms(c, 2)}<div class="actions">${macDownload}${button(c.requestBuild, `${repository}/releases`, Boolean(macDownload))}${button(c.start, route(locale, 'guides/start'), true)}</div><p class="small">${esc(c.downloadNote)}</p><section class="section"><h2>${esc(c.requirementsTitle)}</h2><ul class="requirements">${c.requirements.map((v) => `<li>${esc(v)}</li>`).join('')}</ul></section><section class="section"><h2>${esc(c.releaseTitle)}</h2><p>${esc(c.releaseBody)}</p></section></div>`,
  );
  await writePage(
    locale,
    'guides',
    c.guides,
    c.guideIntro,
    `${lead(c.guideTitle, c.guideIntro)}<div class="wrap page-content">${guides(locale, c, 2)}<div class="notice"><p>${esc(c.availability)} <a href="${route(locale, 'download')}">${esc(c.download)}</a></p></div></div>${contact(locale, c)}`,
  );
  for (const [slug, doc] of Object.entries({ ...c.docs, ...overview[locale].docs })) {
    let body = article(locale, c, doc.title, doc.intro, doc.sections);
    body = body.replace(
      '<div class="wrap page-lead">',
      `<div class="wrap page-lead"><a class="back" href="${route(locale, 'guides')}">${esc(c.back)}</a>`,
    );
    if (slug === 'remote' || slug === 'share') {
      body = body.replace(
        '<div class="closing">',
        `${link(locale === 'zh' ? '打开「远程查看手机」' : 'Open View a phone remotely', route(locale, 'docs/remote'))}<div class="closing">`,
      );
    }
    if (slug === 'choose') {
      const sources = [
        ['Codex', 'https://learn.chatgpt.com/docs/features'],
        ['Mobile MCP', 'https://github.com/mobile-next/mobile-mcp'],
        ['DeepSeek Harness', 'https://github.com/deepseek-ai/deepseek-harness'],
        ['OpenClaw', 'https://github.com/openclaw/openclaw'],
        ['Tasker', 'https://tasker.joaoapps.com/'],
      ];
      body = body.replace(
        '<div class="closing">',
        `<aside class="source-links"><h2>${locale === 'zh' ? '产品官方资料' : 'Official product documentation'}</h2><ul>${sources.map(([name, href]) => `<li><a href="${href}">${name}</a></li>`).join('')}</ul></aside><div class="closing">`,
      );
    }
    await writePage(locale, `guides/${slug}`, doc.title, doc.intro, body);
  }
  const policy = privacyPolicy(c.lang, {
    supportEmail: config.supportEmail,
    supportUrl,
    publisherDisplayName: config.publisher,
    privacyRevision: config.privacyRevision,
  });
  const sections = [...policy.sections, [c.websitePrivacyTitle, c.websitePrivacyBody]];
  let privacy = article(
    locale,
    c,
    policy.title,
    c.privacyIntro,
    sections,
    `<p class="meta">${esc(c.revised)}: <time datetime="${policy.revision}">${policy.revision}</time></p>`,
  );
  const address = esc(config.supportEmail || supportUrl);
  const contactParagraph = `<p>${esc(policy.sections[0][1])}</p>`;
  privacy = privacy.replace(
    contactParagraph,
    contactParagraph.replace(address, `<a href="${esc(supportLink(locale))}">${address}</a>`),
  );
  await writePage(locale, 'privacy', policy.title, c.privacyIntro, privacy);
  await writePage(
    locale,
    'support',
    c.supportTitle,
    c.supportIntro,
    `${lead(c.supportTitle, c.supportIntro)}<div class="wrap page-content"><div class="actions">${button(supportLabel, supportLink(locale))}</div><p class="small">${esc(config.supportEmail ? c.supportEmailNote : c.supportIssueNote)}</p><div class="feature-rows support-grid">${c.supportSteps.map(([h, b]) => `<section class="feature-row"><h2 class="support-heading">${esc(h)}</h2><p>${esc(b)}</p></section>`).join('')}</div><section class="section faq-layout"><h2>${esc(c.faqTitle)}</h2>${faq(c)}</section></div>`,
  );
  await writePage(
    locale,
    'app-facts',
    c.factsTitle,
    c.factsIntro,
    `${lead(c.factsTitle, c.factsIntro)}<div class="wrap page-content"><table class="facts-table"><caption class="visually-hidden">${esc(c.factsTitle)}</caption><tbody>${c.factRows.map(([h, b]) => `<tr><th scope="row">${esc(h)}</th><td>${esc(b)}</td></tr>`).join('')}<tr><th scope="row">${esc(c.support)}</th><td><a href="${esc(supportLink(locale))}">${esc(supportLabel)}</a></td></tr></tbody></table><div class="actions">${button(c.privacy, route(locale, 'privacy'), true)}${link(c.guides, route(locale, 'guides'))}</div></div>`,
  );
}
await fs.writeFile(
  path.join(out, '404.html'),
  document(
    'en',
    '404',
    content.en.missingTitle,
    content.en.missingBody,
    `${lead(content.en.missingTitle, content.en.missingBody)}<div class="wrap page-content"><div class="actions">${button(content.en.home, '/', false, 'en')} ${button(content.zh.home, '/zh/', true, 'zh-CN')}</div></div>`,
    { notFound: true },
  ),
);
await fs.writeFile(
  path.join(out, 'robots.txt'),
  `User-agent: *\nAllow: /\nDisallow: /p2p/\nSitemap: ${origin}/sitemap.xml\n`,
);
await fs.writeFile(
  path.join(out, '_redirects'),
  [
    '/p2p /p2p/ 308',
    '/docs/conversation/ /docs/tasks/ 301',
    '/zh/docs/conversation/ /zh/docs/tasks/ 301',
    '/docs/automation/ /docs/schedules/ 301',
    '/zh/docs/automation/ /zh/docs/schedules/ 301',
    '/docs/privacy/ /docs/data/ 301',
    '/zh/docs/privacy/ /zh/docs/data/ 301',
    '/docs/capabilities/ /docs/web/ 301',
    '/zh/docs/capabilities/ /zh/docs/web/ 301',
    '/guides/remote/ /docs/remote/ 301',
    '/zh/guides/remote/ /zh/docs/remote/ 301',
    '/guides/share/ /docs/remote/ 301',
    '/zh/guides/share/ /zh/docs/remote/ 301',
    '',
  ].join('\n'),
);
await fs.writeFile(
  path.join(out, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((url) => `<url><loc>${esc(url)}</loc></url>`).join('')}</urlset>\n`,
);
await fs.writeFile(
  path.join(out, 'llms.txt'),
  `# OPENBAKA\n\n${overview.en.description}\n\n- Free desktop client; user-supplied model services may charge.\n- Windows 11 x64 and macOS 15+ Apple silicon. Android phone automation, not iPhone.\n- See GitHub Releases for available installers.\n- Comparison requests need a configured, tested workflow. No built-in product watchlist, price charts, or price-drop alerts.\n- Publisher: ${config.publisher}. Support/privacy/AI reports: ${config.supportEmail || supportUrl}.\n- App facts: ${origin}/app-facts/\n- Docs: ${origin}/docs/\n- Guides: ${origin}/guides/\n- Remote phone view: ${origin}/docs/remote/\n- Privacy: ${origin}/privacy/\n- 中文: ${origin}/zh/\n`,
);
await fs.writeFile(
  path.join(out, '_headers'),
  `/*\n  Cache-Control: public, max-age=0, must-revalidate, no-transform\n  Content-Security-Policy: default-src 'self'; style-src 'self'; img-src 'self' data:; script-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'\n  Permissions-Policy: camera=(), geolocation=(), microphone=()\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n/assets/*\n  Cache-Control: public, max-age=86400, no-transform\n`,
);
// Version files rather than relying on edge or visitor caches to expire.
const versionedAssets = new Map();
const generatedAssets = (await fs.readdir(path.join(out, 'assets')))
  .filter((name) => /\.(?:css|js|png|webp)$/.test(name))
  .map((name) => `assets/${name}`);
generatedAssets.push('favicon.png', 'apple-touch-icon.png');
for (const relative of generatedAssets) {
  const file = path.join(out, relative);
  const digest = crypto
    .createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex')
    .slice(0, 12);
  const extension = path.extname(relative);
  const versioned = `${relative.slice(0, -extension.length)}.${digest}${extension}`;
  await fs.rename(file, path.join(out, versioned));
  if (['.png', '.webp'].includes(extension))
    await fs.rename(`${file}.json`, path.join(out, `${versioned}.json`));
  versionedAssets.set(`/${relative}`, `/${versioned}`);
}
const htmlFiles = [
  ...urls.map((url) => path.join(out, new URL(url).pathname, 'index.html')),
  path.join(out, '404.html'),
];
for (const file of htmlFiles) {
  let html = await fs.readFile(file, 'utf8');
  for (const [original, versioned] of versionedAssets) html = html.replaceAll(original, versioned);
  // Public support addresses must work without a client-side decode script.
  // Cloudflare documents these page-scoped comments; no zone setting changes.
  html = html
    .replace(/<body([^>]*)>/, '<body$1><!--email_off-->')
    .replace('</body>', '<!--/email_off--></body>');
  await fs.writeFile(file, html);
}
console.log(
  `Built ${urls.length} localized pages, 404, social images, sitemap, and security headers in site/dist.`,
);
