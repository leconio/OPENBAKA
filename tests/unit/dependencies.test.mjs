import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { packageFile } from '../../packages/host/src/dependencies.mjs';

test('dependency metadata uses the package root when an export map redirects package.json', () => {
  const metadata = JSON.parse(
    fs.readFileSync(packageFile('@modelcontextprotocol/sdk', 'package.json'), 'utf8'),
  );
  assert.equal(metadata.name, '@modelcontextprotocol/sdk');
  assert.equal(metadata.version, '1.32.2');
});
