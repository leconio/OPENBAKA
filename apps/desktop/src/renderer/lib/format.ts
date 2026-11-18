import { t as tr, getLocale } from '../../../../../packages/i18n/src/index.mjs';

const esc = (value: any) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export const time = (date?: string, full = false) =>
  date
    ? new Date(date).toLocaleString(
        getLocale(),
        full ? { hour12: false } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false },
      )
    : tr('desktop.noRecords');
export const date = (d?: string) => (d ? new Date(d).toLocaleDateString(getLocale()) : '—');

export function friendlyModel(m: any) {
  if (!m) return tr('desktop.selectModel');
  const id = m.model || '';
  return /deepseek.*flash/i.test(id)
    ? 'DeepSeek Flash'
    : /glm.*flash/i.test(id)
      ? 'GLM 5.3 Flash'
      : /minimax.*flash/i.test(id)
        ? 'MiniMax Flash'
        : m.name || id;
}

function tableCells(line: string) {
  // A backslash immediately before a pipe makes it cell text.
  const cells = line
    .trim()
    .replace(/^\|/, '')
    .split(/(?<!\\)\|/);
  if (cells.length > 1 && cells.at(-1) === '') cells.pop();
  return cells.map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function parseTableHeader(header: string, separator?: string) {
  if (!separator?.includes('|') || !/^[\s|:-]+$/.test(separator) || !header.includes('|')) return;
  const headings = tableCells(header);
  const delimiters = tableCells(separator);
  if (headings.length !== delimiters.length || !delimiters.every((cell) => /^:?-+:?$/.test(cell))) return;
  const alignments = delimiters.map((cell) =>
    cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : 'start',
  );
  return { headings, alignments };
}

const fencePattern = /^```/;
const headingPattern = /^#{1,3}\s+(.+)$/;
const listItemPattern = /^\s*(?:([-*])|(\d+)\.)\s+(.+)$/;

type AnswerBlock = { type: 'text' | 'table'; html: string };

export function formatAnswerBlocks(text: string, tables = true) {
  // A deliberately small Markdown subset: escape every character before markup.
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  const lines = String(text || '').split('\n'),
    result: string[] = [];
  const blocks: AnswerBlock[] = [];
  const addBlock = (type: AnswerBlock['type']) => {
    if (!result.length) return;
    blocks.push({ type, html: result.join('') });
    result.length = 0;
  };
  let list = '',
    code = false,
    codeLines: string[] = [],
    paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      result.push(`<p>${paragraph.join('<br>')}</p>`);
      paragraph = [];
    }
    if (list) {
      result.push(`</${list}>`);
      list = '';
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fencePattern.test(line)) {
      flush();
      if (code) {
        result.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
        codeLines = [];
      }
      code = !code;
      continue;
    }
    if (code) {
      codeLines.push(line);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const li = line.match(listItemPattern);
    if (li) {
      if (paragraph.length) {
        result.push(`<p>${paragraph.join('<br>')}</p>`);
        paragraph = [];
      }
      const kind = li[2] ? 'ol' : 'ul';
      if (list !== kind) {
        if (list) result.push(`</${list}>`);
        result.push(`<${kind}>`);
        list = kind;
      }
      result.push(`<li>${inline(li[3])}</li>`);
      continue;
    }
    if (list) {
      result.push(`</${list}>`);
      list = '';
    }
    const h = line.match(headingPattern);
    if (h) {
      flush();
      result.push(`<h3>${inline(h[1])}</h3>`);
      continue;
    }
    const table = tables && parseTableHeader(line, lines[i + 1]);
    if (!table) {
      paragraph.push(inline(line));
      continue;
    }
    flush();
    addBlock('text');
    const { headings, alignments } = table;
    result.push('<table><thead><tr>');
    for (const [column, cell] of headings.entries()) {
      result.push(`<th scope="col" style="text-align:${alignments[column]}">${inline(cell)}</th>`);
    }
    result.push('</tr></thead><tbody>');
    i++;
    for (; i + 1 < lines.length; i++) {
      const row = lines[i + 1];
      if (!row.trim() || fencePattern.test(row) || headingPattern.test(row) || listItemPattern.test(row)) {
        break;
      }
      const cells = tableCells(row);
      result.push('<tr>');
      for (const [column, alignment] of alignments.entries()) {
        result.push(`<td style="text-align:${alignment}">${inline(cells[column] ?? '')}</td>`);
      }
      result.push('</tr>');
    }
    result.push('</tbody></table>');
    addBlock('table');
  }
  flush();
  if (codeLines.length) result.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
  addBlock('text');
  return blocks;
}

export function formatAnswer(text: string) {
  return formatAnswerBlocks(text, false)[0]?.html ?? '';
}
