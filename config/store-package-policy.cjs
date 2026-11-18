const assert = require('node:assert/strict');

// OPENBAKA uses the SDK profile and selected channel source adapters. These
// upstream CLI features are not exposed by the Store app.
const omittedEdges = {
  'node_modules/@deepseek-ai/dsh': ['@deepseek-ai/dsh-experimental-voice-input-bundle'],
  'node_modules/@xmanrui/dsh-im': [
    '@matrix-org/olm',
    '@tencent-qqmail/agently-cli',
    'imapflow',
    'mailparser',
    'nodemailer',
  ],
};
module.exports = {
  omittedEdges,
  excludedFiles: [
    '**/*.{d.ts,d.mts,d.cts}',
    '**/{test,tests,__tests__,examples,example,benchmark,benchmarks,dist-test*,coverage}/**',
    // Source channel modules are loaded through transport-utils.mjs. Keep the
    // channel sources, locale data, card JSON, licenses and package metadata.
    '@xmanrui/dsh-im/lib{,/**}',
    '@xmanrui/dsh-im/assets/**/*.{png,jpg,jpeg,gif}',
    'openai/src{,/**}',
    '@anthropic-ai/sdk/src{,/**}',
  ],
  assertVersions(packages) {
    assert.equal(packages['node_modules/@deepseek-ai/dsh']?.version, '0.2.1-rc.5');
    assert.equal(packages['node_modules/@xmanrui/dsh-im']?.version, '5.10.0');
  },
  omittedFor(name) {
    return omittedEdges[`node_modules/${name}`] || [];
  },
};
