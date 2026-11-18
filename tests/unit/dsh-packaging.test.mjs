import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const previous = new Map(['KAKA_MAC_SMOKE', 'KAKA_DISTRIBUTION'].map((key) => [key, process.env[key]]));
let config;
try {
  process.env.KAKA_MAC_SMOKE = '1';
  process.env.KAKA_DISTRIBUTION = '0';
  config = require('../../config/electron-builder.cjs');
} finally {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
const exclusions = require('../../config/dsh-dependencies.cjs');
const { packages } = require('../../package-lock.json');
const storePolicy = require('../../config/store-package-policy.cjs');
const redistribution = require('../../config/redistribution-policy.cjs');

test('desktop packages exclude restricted payloads and retain the manual QQ SDK', () => {
  const removed = exclusions(packages, { omittedDependencies: redistribution.dependencies });
  for (const name of ['@tencent-connect/qqbot-connector', '@whiskeysockets/baileys', 'libsignal']) {
    assert.ok(removed.includes(`${name}{,/**}`), name);
    assert.ok(config.files.includes(`!node_modules/**/${name}{,/**}`), name);
    assert.ok(config.mac.files.includes(`!node_modules/**/${name}{,/**}`), name);
  }
  assert.ok(!removed.includes('@tencent-connect/qqbot-nodejs{,/**}'));
  assert.ok(config.files.includes('NOTICE'));
});

test('Store pruning drops unused voice and mail dependencies and keeps PDF and channel engines', () => {
  storePolicy.assertVersions(packages);
  const removed = exclusions(packages, {
    omittedDependencies: ['@whiskeysockets/baileys'],
    omittedEdges: storePolicy.omittedEdges,
  });
  for (const name of [
    'sherpa-onnx-node',
    'sherpa-onnx-win-x64',
    '@tencent-qqmail/agently-cli',
    'imapflow',
    'mailparser',
    'nodemailer',
    '@matrix-org/olm',
  ])
    assert.ok(removed.includes(`${name}{,/**}`), name);
  for (const name of [
    '@napi-rs/canvas',
    '@napi-rs/canvas-win32-x64-msvc',
    'sharp',
    '@img/sharp-win32-x64',
    'pdfjs-dist',
    '@mobilenext/mobile-mcp',
    '@wecom/aibot-node-sdk',
    '@tencent-connect/qqbot-nodejs',
  ])
    assert.ok(!removed.includes(`${name}{,/**}`), name);
  assert.ok(
    !exclusions(packages).includes('sherpa-onnx-node{,/**}'),
    'Direct packages retain the original dependency set',
  );
  assert.throws(() =>
    storePolicy.assertVersions({ ...packages, 'node_modules/@xmanrui/dsh-im': { version: 'unknown' } }),
  );
});

test('Windows and macOS both omit CLI-only DSH profiles while keeping the SDK runtime', () => {
  for (const pattern of exclusions(packages)) {
    assert.ok(config.files.includes(`!node_modules/${pattern}`), pattern);
    assert.ok(config.mac.files.includes(`!node_modules/${pattern}`), pattern);
  }
  const removed = exclusions(packages);
  for (const name of ['@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-experimental-inspector-profile'])
    assert.ok(removed.includes(`${name}{,/**}`));
  for (const name of [
    '@deepseek-ai/dsh',
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-sdk-client',
    '@deepseek-ai/dsh-llm-pi-ai',
    '@deepseek-ai/dsh-compaction-basic',
    '@earendil-works/pi-ai',
  ])
    assert.ok(!removed.includes(`${name}{,/**}`), name);
});

test('an unknown DSH version is not pruned using an unverified dependency split', () => {
  assert.deepEqual(
    exclusions({
      ...packages,
      'node_modules/@deepseek-ai/dsh': { ...packages['node_modules/@deepseek-ai/dsh'], version: 'different' },
    }),
    [],
  );
});
