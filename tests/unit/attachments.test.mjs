import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ZipFile } from 'yazl';
import {
  AttachmentStore,
  attachmentBytes,
  ATTACHMENT_MAX_BYTES,
} from '../../packages/host/src/attachments.mjs';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=',
  'base64',
);
async function fixture(t) {
  const root = path.resolve('.kaka/attachment-tests');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'run-'));
  t.after(async () => {
    assert.ok(path.resolve(directory).startsWith(root + path.sep));
    await fs.rm(directory, { recursive: true, force: true });
  });
  return new AttachmentStore(directory);
}
async function zip(entries) {
  const archive = new ZipFile(),
    parts = [];
  for (const [name, data] of Object.entries(entries)) archive.addBuffer(Buffer.from(data), name);
  const done = new Promise((resolve, reject) => {
    archive.outputStream.on('data', (data) => parts.push(data));
    archive.outputStream.on('end', () => resolve(Buffer.concat(parts)));
    archive.outputStream.on('error', reject);
  });
  archive.end();
  return done;
}
function pdf(count = 1) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const kids = [];
  for (let index = 1; index <= count; index++) {
    const page = objects.length + 1,
      kid = page + 1;
    kids.push(page + ' 0 R');
    const stream = 'BT /F1 12 Tf 30 180 Td (Attachment PDF fixture page ' + index + ') Tj ET';
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        kid +
        ' 0 R >>',
    );
    objects.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream');
  }
  objects[1] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + count + ' >>';
  let content = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(content));
    content += index + 1 + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = Buffer.byteLength(content);
  content +=
    'xref\n0 ' +
    (objects.length + 1) +
    '\n0000000000 65535 f \n' +
    offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' +
    (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' +
    xref +
    '\n%%EOF';
  return Buffer.from(content);
}
test('image-only input becomes a real image prompt, while unsupported models receive no image bytes', async (t) => {
  const store = await fixture(t),
    attachments = await store.receive([{ name: 'reference.png', mimeType: 'image/png', data: png }]);
  const task = { attachments, model: { vision: true } },
    blocks = await store.promptBlocks(task, 'Use this reference');
  assert.equal(blocks[1].type, 'image');
  assert.equal(blocks[1].data, png.toString('base64'));
  assert.ok(blocks[0].text.includes(attachments[0].id));
  const textOnly = await store.promptBlocks({ ...task, model: { vision: false } });
  assert.equal(textOnly.length, 1);
  assert.match(textOnly[0].text, /does not support image/);
});
test('attachments are task-owned, detect changes and never accept arbitrary host paths', async (t) => {
  const store = await fixture(t),
    attachments = await store.receive([
      { name: '../../document.txt', data: Buffer.from('synthetic user text') },
    ]);
  const task = { attachments };
  assert.ok(!attachments[0].name.includes('/'));
  assert.match((await store.read(task, attachments[0].id)).content[0].text, /synthetic user text/);
  await assert.rejects(store.read({ attachments: [] }, attachments[0].id));
  assert.throws(() => store.file('../../secret'));
  await fs.writeFile(store.file(attachments[0].id), 'changed');
  await assert.rejects(store.materialize(task, attachments[0].id), /变更/);
});
test('explicit read budgets and runtime bounds reject safely while batches exceed the old file count', async (t) => {
  const store = await fixture(t);
  let downloads = 0,
    finalized = false;
  await assert.rejects(
    store.receive([
      {
        size: ATTACHMENT_MAX_BYTES + 1,
        load: () => {
          downloads++;
        },
      },
    ]),
  );
  assert.equal(downloads, 0);
  assert.equal((await store.receive(Array.from({ length: 21 }, () => ({ data: png })))).length, 21);
  const stream = (async function* () {
    try {
      yield Buffer.alloc(4);
      yield Buffer.alloc(4);
    } finally {
      finalized = true;
    }
  })();
  await assert.rejects(attachmentBytes(stream, 5));
  assert.equal(finalized, true);
  await assert.rejects(store.receive([{ data: Buffer.from('not an image'), mimeType: 'image/png' }]));
});
test('PDF, DOCX and XLSX documents are actually parsed in a bounded worker', async (t) => {
  const store = await fixture(t);
  const docx = await zip({
    'word/document.xml':
      '<w:document xmlns:w="urn:fixture"><w:body><w:p><w:r><w:t>Word attachment fixture</w:t></w:r></w:p></w:body></w:document>',
  });
  const xlsx = await zip({
    'xl/sharedStrings.xml': '<sst><si><t>Spreadsheet fixture</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
  });
  const attachments = await store.receive([
    { name: 'fixture.pdf', data: pdf() },
    { name: 'fixture.docx', data: docx },
    { name: 'fixture.xlsx', data: xlsx },
  ]);
  const task = { attachments };
  for (const [index, expected] of [
    [0, /Attachment PDF fixture/],
    [1, /Word attachment fixture/],
    [2, /Spreadsheet fixture.*42/],
  ])
    assert.match((await store.read(task, attachments[index].id)).content[0].text, expected);
});
test('Office XML entities are rejected while large legitimate document text remains readable', async (t) => {
  const store = await fixture(t),
    dtd = await zip({
      'word/document.xml':
        '<!DOCTYPE x [<!ENTITY leak SYSTEM "file:///private">]><w:document>&leak;</w:document>',
    }),
    largeText = 'x'.repeat(9 * 1024 * 1024) + 'END_OF_DOCUMENT',
    huge = await zip({
      'word/document.xml':
        '<w:document><w:body><w:p><w:r><w:t>' + largeText + '</w:t></w:r></w:p></w:body></w:document>',
    });
  const invalid = await store.receive([{ name: 'invalid.docx', data: dtd }]);
  await assert.rejects(store.read({ attachments: invalid }, invalid[0].id));
  const attachments = await store.receive([{ name: 'large.docx', data: huge }]);
  const first = JSON.parse((await store.read({ attachments }, attachments[0].id)).content[0].text);
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, 200000);
  const tail = JSON.parse(
    (await store.read({ attachments }, attachments[0].id, { offset: largeText.length - 30 })).content[0].text,
  );
  assert.match(tail.text, /END_OF_DOCUMENT/);
  assert.equal(tail.nextOffset, null);
});
test('audio and video are preserved and explicitly do not become invented transcripts', async (t) => {
  const store = await fixture(t),
    attachments = await store.receive([
      { name: 'clip.mp4', mimeType: 'video/mp4', data: Buffer.from('synthetic video fixture') },
      { name: 'voice.ogg', mimeType: 'audio/ogg', data: Buffer.from('synthetic audio fixture') },
    ]);
  assert.equal(attachments[0].kind, 'video');
  assert.equal(attachments[1].kind, 'audio');
  assert.match((await store.read({ attachments }, attachments[0].id)).content[0].text, /media_read.*主模型/);
  assert.equal(
    (await store.materialize({ attachments }, attachments[1].id)).bytes.toString(),
    'synthetic audio fixture',
  );
});
test('generated result documents exceed the old size quota and preserve file types and ownership', async (t) => {
  const store = await fixture(t),
    task = {};
  const file = await store.createResult(task, 'summary.csv', 'name,count\nfixture,3');
  assert.equal((await store.materialize(task, file.id)).bytes.toString(), 'name,count\nfixture,3');
  await assert.rejects(store.createResult(task, 'run.exe', 'anything'));
  const large = await store.createResult(task, 'large.txt', 'x'.repeat(1024 * 1024 + 1));
  assert.equal((await store.materialize(task, large.id)).bytes.length, 1024 * 1024 + 1);
});

test('original files larger than 32 MiB and a message larger than 64 MiB are preserved byte-for-byte', async (t) => {
  const store = await fixture(t),
    bytes = Buffer.alloc(33 * 1024 * 1024, 65);
  const attachments = await store.receive([
    { name: 'one.bin', data: bytes },
    { name: 'two.bin', data: bytes },
  ]);
  assert.equal(attachments.length, 2);
  assert.equal(
    attachments.reduce((sum, file) => sum + file.size, 0),
    66 * 1024 * 1024,
  );
  assert.deepEqual((await store.materialize({ attachments }, attachments[1].id)).bytes, bytes);
});

test('document parsing cancellation releases the worker queue for the next file', async (t) => {
  const store = await fixture(t),
    bytes = await zip({
      'word/document.xml': '<w:document><w:p><w:t>' + 'content '.repeat(100000) + '</w:t></w:p></w:document>',
    });
  const attachments = await store.receive([{ name: 'large.docx', data: bytes }]),
    controller = new AbortController();
  const pending = store.read({ attachments }, attachments[0].id, { signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(pending);
  const valid = await store.receive([{ name: 'small.txt', data: Buffer.from('still available') }]);
  assert.match((await store.read({ attachments: valid }, valid[0].id)).content[0].text, /still available/);
});

test('PDF extraction includes real content beyond the old 30-page cutoff', async (t) => {
  const store = await fixture(t),
    attachments = await store.receive([{ name: 'long.pdf', data: pdf(32) }]);
  const result = JSON.parse((await store.read({ attachments }, attachments[0].id)).content[0].text);
  assert.match(result.text, /fixture page 32/);
  assert.equal(result.truncated, false);
  assert.equal(result.nextOffset, null);
});
