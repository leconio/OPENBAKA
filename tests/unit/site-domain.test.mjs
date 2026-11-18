import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../site/src/worker.mjs';

test('an optional PUBLIC_HOST limits the site and provider aliases are unavailable without redirects', async () => {
  let assets = 0;
  const assetsFetch = async () => {
    assets++;
    return new Response('website');
  };
  const env = { PUBLIC_HOST: 'example.com', ASSETS: { fetch: assetsFetch } };
  for (const host of ['other.example.com', 'project.pages.dev', 'preview.project.pages.dev']) {
    const response = await worker.fetch(new Request('https://' + host + '/zh/'), env);
    assert.equal(response.status, 410);
    assert.equal(response.headers.get('location'), null);
  }
  assert.equal(assets, 0);
  const response = await worker.fetch(new Request('https://example.com/zh/'), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'website');
  assert.equal(assets, 1);
  const open = await worker.fetch(new Request('https://any.example/zh/'), { ASSETS: { fetch: assetsFetch } });
  assert.equal(open.status, 200);
  assert.equal(assets, 2);
});
