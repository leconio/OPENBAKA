import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const groups = [
  { zh: '开始', en: 'Start', pages: ['index', 'quickstart', 'models', 'phones'] },
  { zh: '做事', en: 'Tasks', pages: ['tasks', 'web', 'files', 'skills', 'schedules'] },
  { zh: '从别处发', en: 'From elsewhere', pages: ['channels', 'wechat', 'remote', 'network'] },
  { zh: '本机', en: 'This computer', pages: ['data'] },
  { zh: '排障', en: 'Troubleshooting', pages: ['troubleshooting'] },
];
const labels = {
  zh: {
    docs: '使用文档',
    menu: '文档目录',
    search: '搜索使用文档',
    placeholder: '搜索文档，如“下载”',
    results: '搜索结果',
    toc: '本页内容',
    updated: '更新于',
    version: '适用版本',
    previous: '上一篇',
    next: '下一篇',
    copy: '复制指令',
    noScript: '可直接阅读全部章节；查找当前页面可使用浏览器的“在页面中查找”。',
  },
  en: {
    docs: 'Docs',
    menu: 'Documentation',
    search: 'Search documentation',
    placeholder: 'Search docs, e.g. “download”',
    results: 'Search results',
    toc: 'On this page',
    updated: 'Updated',
    version: 'For version',
    previous: 'Previous',
    next: 'Next',
    copy: 'Copy prompt',
    noScript: 'All chapters remain readable. Use your browser’s Find in page command to search this page.',
  },
};
export const escapeHTML = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const href = (value) => {
  assert.match(
    value,
    /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/,
    'Documentation links must use an explicit safe destination',
  );
  return escapeHTML(value);
};
function inline(text) {
  const token = /(`[^`]+`|\*\*[^*]+\*\*|\[([^\]]+)\]\(([^\s)]+)\))/g;
  let result = '',
    end = 0;
  for (const match of text.matchAll(token)) {
    result += escapeHTML(text.slice(end, match.index));
    if (match[0].startsWith('`')) result += `<code>${escapeHTML(match[0].slice(1, -1))}</code>`;
    else if (match[0].startsWith('**')) result += `<strong>${escapeHTML(match[0].slice(2, -2))}</strong>`;
    else result += `<a href="${href(match[3])}">${escapeHTML(match[2])}</a>`;
    end = match.index + match[0].length;
  }
  return result + escapeHTML(text.slice(end));
}
// A deliberately small, escaped Markdown vocabulary for authored user guides.
// No raw HTML, embedded scripts or external Markdown runtime is executed.
function markdown(body, locale) {
  const lines = body.trim().split('\n');
  const toc = [],
    output = [];
  let index = 0,
    section = 0;
  const special = (line) => /^(?:#{1,3} |```|> |[-*] |\d+\. |\|)/.test(line);
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim() || /^# /.test(line)) {
      index++;
      continue;
    }
    if (line.startsWith('```')) {
      const code = [];
      index++;
      while (index < lines.length && !lines[index].startsWith('```')) code.push(lines[index++]);
      assert.ok(index < lines.length, 'Unclosed documentation code fence');
      index++;
      output.push(`<pre><code>${escapeHTML(code.join('\n'))}</code></pre>`);
    } else if (/^## /.test(line)) {
      const title = line.slice(3),
        id = `section-${++section}`;
      toc.push({ title, id });
      output.push(`<h2 id="${id}">${inline(title)}</h2>`);
      index++;
    } else if (/^### /.test(line)) {
      output.push(`<h3>${inline(line.slice(4))}</h3>`);
      index++;
    } else if (line.startsWith('> ')) {
      const text = [];
      while (lines[index]?.startsWith('> ')) text.push(lines[index++].slice(2));
      output.push(
        `<div class="docs-example"><blockquote><p>${inline(text.join('\n'))}</p></blockquote><button type="button" class="docs-copy" hidden>${labels[locale].copy}</button></div>`,
      );
    } else if (/^(?:[-*] |\d+\. )/.test(line)) {
      const ordered = /^\d+\. /.test(line),
        items = [];
      const pattern = ordered ? /^\d+\. / : /^[-*] /;
      while (pattern.test(lines[index] || ''))
        items.push(`<li>${inline(lines[index++].replace(pattern, ''))}</li>`);
      const tag = ordered ? 'ol' : 'ul';
      output.push(`<${tag}>${items.join('')}</${tag}>`);
    } else if (line.startsWith('|')) {
      const rows = [];
      while (lines[index]?.startsWith('|'))
        rows.push(
          lines[index++]
            .split('|')
            .slice(1, -1)
            .map((cell) => cell.trim()),
        );
      assert.ok(
        rows.length >= 3 && rows[1].every((cell) => /^:?-+:?$/.test(cell)),
        'Table requires a header separator',
      );
      const [head, , ...data] = rows;
      assert.ok(
        data.every((row) => row.length === head.length),
        'Table column count',
      );
      const tableHint =
        locale === 'zh'
          ? '表格可左右滑动，查看完整内容。'
          : 'Scroll the table horizontally to read all columns.';
      output.push(
        `<p class="docs-table-hint">${tableHint}</p><div class="docs-table-scroll" tabindex="0" role="region" aria-label="${locale === 'zh' ? '可横向滚动的对照表' : 'Horizontally scrollable comparison table'}"><table><thead><tr>${head.map((cell) => `<th scope="col">${inline(cell)}</th>`).join('')}</tr></thead><tbody>${data.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`,
      );
    } else {
      const paragraph = [];
      while (index < lines.length && lines[index].trim() && !special(lines[index]))
        paragraph.push(lines[index++]);
      assert.ok(paragraph.length, `Unsupported documentation line: ${line}`);
      output.push(`<p>${inline(paragraph.join(' '))}</p>`);
    }
  }
  return { html: output.join('\n'), toc };
}

export async function loadDocs(locale) {
  const result = [];
  for (const group of groups)
    for (const slug of group.pages) {
      const source = await fs.readFile(new URL(`../docs/${locale}/${slug}.md`, import.meta.url), 'utf8');
      const parts = /^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(source.replaceAll('\r\n', '\n'));
      assert.ok(parts, `Documentation frontmatter: ${locale}/${slug}`);
      const meta = Object.fromEntries(
        parts[1].split('\n').map((line) => {
          const delimiter = line.indexOf(':');
          assert.ok(delimiter > 0, 'Metadata must be key: value');
          return [line.slice(0, delimiter).trim(), line.slice(delimiter + 1).trim()];
        }),
      );
      assert.ok(meta.title && meta.description && /^\d{4}-\d{2}-\d{2}$/.test(meta.updated));
      const body = parts[2].trimStart();
      assert.ok(body.startsWith(`# ${meta.title}\n`), `Documentation title: ${locale}/${slug}`);
      result.push({ slug, group: group[locale], ...meta, body, ...markdown(body, locale) });
    }
  return result;
}
const docRoute = (locale, slug) =>
  `${locale === 'zh' ? '/zh' : ''}/docs/${slug === 'index' ? '' : slug + '/'}`;

export function renderDoc(doc, docs, locale, version) {
  const l = labels[locale];
  const at = docs.indexOf(doc);
  const navigation = groups
    .map(
      (group) =>
        `<div class="docs-nav-group"><p>${escapeHTML(group[locale])}</p>${group.pages
          .map((slug) => {
            const item = docs.find((page) => page.slug === slug);
            return `<a href="${docRoute(locale, slug)}"${slug === doc.slug ? ' aria-current="page"' : ''}>${escapeHTML(item.navTitle || item.title)}</a>`;
          })
          .join('')}</div>`,
    )
    .join('');
  const adjacent = (item, label) =>
    item
      ? `<a href="${docRoute(locale, item.slug)}"><span>${label}</span><strong>${escapeHTML(item.navTitle || item.title)}</strong></a>`
      : '<span></span>';
  return `<div class="wrap docs-grid"><aside class="docs-sidebar"><details class="docs-navigation" open><summary>${l.menu}</summary><div class="docs-navigation-body"><div class="docs-search" hidden><label for="docs-query">${l.search}</label><input type="search" id="docs-query" placeholder="${escapeHTML(l.placeholder)}" autocomplete="off" spellcheck="false" aria-controls="docs-results"><p id="docs-search-status" role="status" aria-live="polite"></p><ul id="docs-results" aria-label="${l.results}" hidden></ul></div><nav class="docs-nav-links" aria-label="${l.menu}">${navigation}</nav><p class="docs-version">OPENBAKA ${escapeHTML(version)}</p><noscript><p>${l.noScript}</p></noscript></div></details></aside><article class="docs-content"><nav class="docs-breadcrumb" aria-label="${locale === 'zh' ? '当前位置' : 'Breadcrumb'}"><a href="${docRoute(locale, 'index')}">${l.docs}</a><span aria-hidden="true">/</span><span>${escapeHTML(doc.group)}</span></nav><header class="docs-heading"><h1>${escapeHTML(doc.title)}</h1><p class="docs-description">${escapeHTML(doc.description)}</p><p class="docs-meta">${l.version} ${escapeHTML(version)} · ${l.updated} <time datetime="${doc.updated}">${doc.updated}</time></p></header><div class="docs-prose">${doc.html}</div><nav class="docs-adjacent" aria-label="${locale === 'zh' ? '相邻章节' : 'Adjacent chapters'}">${adjacent(docs[at - 1], l.previous)}${adjacent(docs[at + 1], l.next)}</nav></article><nav class="docs-toc" aria-label="${l.toc}"><p>${l.toc}</p>${doc.toc.map((item) => `<a href="#${item.id}">${escapeHTML(item.title)}</a>`).join('')}</nav></div>`;
}

export function searchData(docs, locale) {
  return docs.map((doc) => ({
    title: doc.title,
    description: doc.description,
    url: docRoute(locale, doc.slug),
    text: doc.body
      .replace(/\[([^\]]+)\]\([^\s)]+\)/g, '$1')
      .replace(/^#+ /gm, '')
      .replaceAll(/[`*|>]/g, '')
      .replaceAll(/\s+/g, ' ')
      .trim(),
  }));
}
