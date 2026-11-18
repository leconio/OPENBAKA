import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const root = path.resolve(process.env.KAKA_RUNTIME_ROOT);
const req = createRequire(path.join(path.dirname(root), 'package.json'));
for (const name of ['yazl', '@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs'])
  assert.ok(req.resolve(name).startsWith(path.join(path.dirname(root), 'node_modules') + path.sep));
const { ZipFile } = req('yazl');
const { createCanvas } = req('@napi-rs/canvas');
const canvas = createCanvas(32, 32);
canvas.getContext('2d').fillRect(0, 0, 32, 32);
assert.equal(canvas.toBuffer('image/png').subarray(1, 4).toString(), 'PNG');
const sharp = req('sharp');
const resized = await sharp(canvas.toBuffer('image/png')).resize(16, 16).png().toBuffer();
assert.equal((await sharp(resized).metadata()).width, 16);
const { AttachmentStore } = await import(pathToFileURL(path.join(root, 'packages/host/src/attachments.mjs')));
const directory = path.resolve(`.kaka/lean-documents-${process.pid}`);
await fs.mkdir(directory, { recursive: true });
const store = new AttachmentStore(directory);
async function zip(entries) {
  const archive = new ZipFile(),
    chunks = [];
  for (const [name, data] of Object.entries(entries)) archive.addBuffer(Buffer.from(data), name);
  const done = new Promise((resolve, reject) => {
    archive.outputStream.on('data', (c) => chunks.push(c));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
  archive.end();
  return done;
}
const stream = 'BT /F1 12 Tf 30 180 Td (Lean packaged PDF fixture) Tj ET';
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
];
let pdf = '%PDF-1.4\n';
const offsets = [0];
for (const [i, object] of objects.entries()) {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
}
const start = Buffer.byteLength(pdf);
pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
  .slice(1)
  .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
  .join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
const fixtures = [
  { name: 'fixture.pdf', data: Buffer.from(pdf), expected: 'Lean packaged PDF fixture' },
  {
    name: 'fixture.docx',
    data: await zip({
      'word/document.xml':
        '<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Lean packaged Word fixture</w:t></w:r></w:p></w:body></w:document>',
    }),
    expected: 'Lean packaged Word fixture',
  },
  {
    name: 'fixture.xlsx',
    data: await zip({
      'xl/sharedStrings.xml': '<sst><si><t>Lean packaged sheet fixture</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
    }),
    expected: 'Lean packaged sheet fixture',
  },
];
for (const fixture of fixtures) {
  const attachments = await store.receive([fixture]);
  const result = await store.read({ attachments }, attachments[0].id);
  assert.ok(result.content[0].text.includes(fixture.expected), fixture.name);
}
const { sourceSnapshotId } = JSON.parse(await fs.readFile(path.join(root, 'build-manifest.json'), 'utf8'));
const report = {
  sourceSnapshotId,
  packagedRuntime: root,
  syntheticDocuments: true,
  nativeCanvasPng: true,
  nativeImageResize: true,
  pdf: true,
  docx: true,
  xlsx: true,
};
const out = path.resolve(process.env.KAKA_RELEASE_EVIDENCE || 'artifacts/qa/windows-store');
await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, 'lean-documents.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
