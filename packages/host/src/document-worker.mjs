import { workerData, parentPort } from 'node:worker_threads';
import { XMLParser } from 'fast-xml-parser';
import yauzl from 'yauzl';
const values = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);
const textOf = (value) =>
  value == null
    ? ''
    : typeof value !== 'object'
      ? String(value)
      : Object.entries(value)
          .filter(([key]) => !key.startsWith('@_'))
          .map(([key, entry]) =>
            key === '#text' || key === 't' || key === 'w:t'
              ? textOf(entry)
              : typeof entry === 'object'
                ? textOf(entry)
                : '',
          )
          .join('');
async function office(bytes, extension) {
  const entries = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(error);
      const files = new Map();
      const fail = (error) => {
        zip.close();
        reject(error);
      };
      zip.on('error', fail);
      zip.on('end', () => resolve(files));
      zip.on('entry', (entry) => {
        if (
          !/^(word\/document\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml)$/.test(entry.fileName)
        ) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (error, stream) => {
          if (error) return fail(error);
          const parts = [];
          stream.on('error', fail);
          stream.on('data', (chunk) => {
            parts.push(chunk);
          });
          stream.on('end', () => {
            const xml = Buffer.concat(parts).toString('utf8');
            if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return fail(new Error('DTD not supported'));
            files.set(entry.fileName, xml);
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
  if (extension === '.docx') {
    const source = entries.get('word/document.xml');
    if (!source) throw new Error('Missing document');
    const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: true });
    const walk = (nodes) =>
      values(nodes)
        .map((node) =>
          Object.entries(node)
            .map(([key, value]) =>
              key === '#text'
                ? String(value)
                : walk(value) + (key === 'w:p' ? '\n' : key === 'w:tc' ? '\t' : ''),
            )
            .join(''),
        )
        .join('');
    return walk(parser.parse(source));
  }
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
  const shared = values(parser.parse(entries.get('xl/sharedStrings.xml') || '<sst/>').sst?.si).map(textOf);
  const sheets = [];
  for (const [name, source] of entries)
    if (name.startsWith('xl/worksheets/')) {
      const rows = values(parser.parse(source).worksheet?.sheetData?.row);
      sheets.push(
        name +
          '\n' +
          rows
            .map((row) =>
              values(row.c)
                .map(
                  (cell) =>
                    `${cell['@_r'] || ''}=${cell['@_t'] === 's' ? shared[Number(cell.v)] || '' : cell['@_t'] === 'inlineStr' ? textOf(cell.is) : cell.v || ''}`,
                )
                .join('\t'),
            )
            .join('\n'),
      );
    }
  if (!sheets.length) throw new Error('Missing sheets');
  return sheets.join('\n\n');
}
try {
  const bytes = Buffer.from(workerData.bytes);
  let text = '';
  if (workerData.extension === '.pdf') {
    const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading = getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: VerbosityLevel.ERRORS,
    });
    const pdf = await loading.promise;
    try {
      for (let index = 1; index <= pdf.numPages; index++) {
        const page = await pdf.getPage(index),
          content = await page.getTextContent();
        text += `[Page ${index}]\n${content.items.map((item) => item.str || '').join(' ')}\n`;
        page.cleanup();
      }
    } finally {
      await loading.destroy();
    }
  } else text = await office(bytes, workerData.extension);
  const { offset = 0, limit = 200000 } = workerData;
  const end = Math.min(text.length, offset + limit);
  parentPort.postMessage({
    text: text.slice(offset, end),
    truncated: end < text.length,
    nextOffset: end < text.length ? end : null,
    totalCharacters: text.length,
  });
} catch {
  parentPort.postMessage({ error: true });
}
