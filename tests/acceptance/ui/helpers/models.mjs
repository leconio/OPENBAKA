import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { t as tr } from '../../../../packages/i18n/src/index.mjs';

// Real packaged renderer, IPC, DPAPI storage and HTTP requests. All credentials
// and model replies are synthetic; this server cannot contact phones or clouds.
export async function verifyModelsUI({ app, page, dataDir, click, state, check, shot, waitFor, size }) {
  const calls = [],
    errors = [];
  let delayList = false;
  const server = http.createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const part of req) raw += part;
      const body = raw ? JSON.parse(raw) : null;
      const api = req.url.split('/')[1];
      const call = { api, method: req.method, url: req.url, body, headers: req.headers };
      calls.push(call);
      res.setHeader('content-type', 'application/json');
      const key =
        api === 'claude' ? req.headers['x-api-key'] : req.headers.authorization?.replace(/^Bearer /, '');
      if (
        key !== 'fixture-provider-key' ||
        req.headers['x-client-id'] !== 'fixture-client' ||
        req.headers['x-tenant'] !== 'fixture-team'
      ) {
        res.writeHead(401);
        return res.end(JSON.stringify({ error: { message: 'Echo fixture-provider-key fixture-client' } }));
      }
      if (req.method === 'GET') {
        if (delayList) await new Promise((resolve) => setTimeout(resolve, 700));
        return res.end(
          JSON.stringify({
            data: [
              {
                id: 'gateway-vision',
                display_name: 'Gateway Vision',
                input_modalities: ['text', 'image'],
                context_window: 65536,
              },
              { id: 'manual-capabilities', display_name: 'Manual capabilities' },
            ],
          }),
        );
      }
      const code = JSON.stringify(body).match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0];
      assert.ok(code);
      if (body.model === 'text-only')
        return res.end(
          JSON.stringify(
            api === 'claude'
              ? { content: [{ type: 'text', text: 'READY' }] }
              : api === 'responses'
                ? { output: [{ type: 'message', content: [{ type: 'output_text', text: 'READY' }] }] }
                : { choices: [{ message: { content: 'READY' } }] },
          ),
        );
      const name = 'kaka_connection_check';
      res.end(
        JSON.stringify(
          api === 'claude'
            ? { content: [{ type: 'tool_use', name, input: { code } }] }
            : api === 'responses'
              ? { output: [{ type: 'function_call', name, arguments: JSON.stringify({ code }) }] }
              : {
                  choices: [
                    {
                      message: { tool_calls: [{ function: { name, arguments: JSON.stringify({ code }) } }] },
                    },
                  ],
                },
        ),
      );
    } catch (error) {
      errors.push(error.message);
      if (!res.headersSent) res.writeHead(500);
      res.end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const config = page.locator('.modal.model');
  const rows = () => page.locator('.model-header-row');
  const fillHeader = async (name, value) => {
    await click('model:addHeader');
    const row = rows().last();
    await row.locator('[data-header-name]').fill(name);
    await row.locator('[data-header-value]').fill(value);
  };
  const readStored = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));
  const clearError = () =>
    page.locator('.modal-error').evaluate((node) => {
      node.textContent = '';
    });
  const layout = async (label) => {
    const result = await config.evaluate((node) => {
      const body = node.querySelector('.modal-body'),
        footer = node.querySelector('.modal-footer');
      const rect = node.getBoundingClientRect();
      return {
        overflow: body.scrollWidth > body.clientWidth,
        inView: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
        footerVisible: footer.getBoundingClientRect().bottom <= innerHeight,
        fonts: Array.from(node.querySelectorAll('input,select,button,label,small')).map((item) =>
          parseFloat(getComputedStyle(item).fontSize),
        ),
      };
    });
    check(
      label + ': readable, bounded dialog and visible footer',
      !result.overflow && result.inView && result.footerVisible && Math.min(...result.fonts) >= 13,
    );
  };
  try {
    await click('settings:models');
    for (const [api, slug, label] of [
      ['openai-completions', 'chat', 'OpenAI compatible'],
      ['openai-responses', 'responses', 'OpenAI Responses'],
      ['anthropic-messages', 'claude', 'Claude Messages'],
    ]) {
      await click('addModel');
      await page.locator('#model-provider').selectOption(api);
      await page.locator('#model-name').fill(label + ' · QA');
      await page.locator('#model-url').fill(base + '/' + slug + '/v1');
      await page.locator('#model-key').fill('fixture-provider-key');
      await fillHeader('X-Client-Id', 'fixture-client');
      await fillHeader('X-Tenant', 'fixture-team');
      await click('listModels');
      await waitFor(async () => (await page.locator('#model-options option').count()) === 2);
      check(
        api + ': authenticated discovery populates model ID and metadata',
        (await page.locator('#model-id').inputValue()) === 'gateway-vision' &&
          (await page.locator('#model-vision').isChecked()),
      );
      await page
        .locator('.model-limits')
        .filter({ has: page.locator('#model-context') })
        .evaluate((node) => {
          node.open = true;
        });
      check(
        api + ': advertised context is adopted',
        (await page.locator('#model-context').inputValue()) === '65536',
      );
      await page
        .locator('.model-limits')
        .filter({ has: page.locator('#model-context') })
        .evaluate((node) => {
          node.open = false;
        });
      check(
        api + ': original media capability is explicit and protocol-gated',
        (await page.locator('#model-media-input').isDisabled()) === (api !== 'openai-completions'),
      );
      if (slug === 'chat') {
        await page.locator('#model-media-input').evaluate((node) => {
          node.closest('details').open = true;
        });
        await page.locator('#model-media-input').selectOption('openai-audio');
      }
      await click('testModel');
      await page
        .locator('#model-test-result')
        .filter({ hasText: tr('desktop.models.connectionCheckPassed') })
        .waitFor();
      check(
        api + ': connection check passes without phone service',
        (await state()).service.status === 'stopped',
      );
      if (slug === 'responses') {
        await shot('model-check-passed');
        await page.locator('.modal-body').evaluate((node) => {
          node.scrollTop = 0;
        });
        await shot('model-config-responses');
        await layout('desktop model editor');
        await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
        await page.waitForFunction(() => document.body.dataset.theme === 'dark');
        await shot('model-config-dark');
        await size(1080, 720);
        await shot('model-config-compact');
        await layout('compact model editor');
        await size(860, 640);
        await shot('model-config-minimum');
        await layout('minimum model editor');
        await size(1440, 900);
        await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
        await page.waitForFunction(() => document.body.dataset.theme === 'light');
      }
      if (slug === 'claude') {
        await page.locator('.modal-body').evaluate((node) => {
          node.scrollTop = 0;
        });
        await shot('model-config-claude');
      }
      await click('saveModel');
      await config.waitFor({ state: 'hidden' });
      const saved = (await state()).models.find((model) => model.name === label + ' · QA');
      check(
        api + ': saved protocol and successful connection stamp survive IPC',
        saved.api === api && saved.lastCheck?.at && saved.hasKey && saved.headers.length === 2,
      );
      const stored = (await readStored()).models.find((model) => model.id === saved.id);
      check(
        api + ': media mode survives encrypted profile storage',
        stored.mediaInput === (slug === 'chat' ? 'openai-audio' : 'none'),
      );
      check(
        api + ': DPAPI ciphertext omits plaintext credentials',
        !!stored.encryptedKey &&
          stored.headers.every((header) => !!header.encryptedValue) &&
          !JSON.stringify(stored).includes('fixture-'),
      );
      await page.locator(`[data-testid="editModel"][data-id="${saved.id}"]`).click();
      check(
        api + ': editing never reveals stored secret values',
        (await page.locator('#model-key').inputValue()) === '' &&
          (await rows()
            .locator('[data-header-value]')
            .evaluateAll((inputs) => inputs.every((input) => !input.value))),
      );
      await layout(api + ': retained-secret editor');
      await click('listModels');
      await waitFor(async () => (await page.locator('#model-options option').count()) === 2);
      await page.locator('#model-name').fill(label + ' · retained');
      await click('saveModel');
      await config.waitFor({ state: 'hidden' });
      const retained = (await readStored()).models.find((model) => model.id === saved.id);
      check(
        api + ': blank edits retain exact encrypted key and header values',
        retained.encryptedKey === stored.encryptedKey &&
          retained.headers.every(
            (header, index) => header.encryptedValue === stored.headers[index].encryptedValue,
          ),
      );
    }
    await click('addModel');
    await page.locator('#model-preset').selectOption('gemini');
    await page.locator('#model-name').fill('Original media · QA');
    await page.locator('#model-id').fill('fixture-primary-media');
    await page.locator('#model-media-input').evaluate((node) => {
      node.closest('details').open = true;
    });
    check(
      'Gemini preset preserves one primary model and enables only its explicit media route',
      (await page.locator('#model-provider').inputValue()) === 'openai-completions' &&
        (await page.locator('#model-media-input').inputValue()) === 'gemini' &&
        (await page.locator('#model-vision').isChecked()),
    );
    await page.locator('#model-media-input').scrollIntoViewIfNeeded();
    await shot('model-original-media');
    await layout('original media editor');
    await size(860, 640);
    await page.locator('#model-media-input').scrollIntoViewIfNeeded();
    await shot('model-original-media-minimum');
    await layout('minimum original media editor');
    await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
    await page.waitForFunction(() => document.body.dataset.theme === 'dark');
    await shot('model-original-media-dark');
    await page.locator('#model-provider').selectOption('anthropic-messages');
    check(
      'switching to an unsupported protocol clears and disables raw media input',
      (await page.locator('#model-media-input').inputValue()) === 'none' &&
        (await page.locator('#model-media-input').isDisabled()),
    );
    await click('closeModal');
    await size(1440, 900);
    await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
    await page.waitForFunction(() => document.body.dataset.theme === 'light');
    const saved = (await state()).models.find(
      (model) => model.api === 'openai-completions' && model.name === 'OpenAI compatible · retained',
    );
    await page.locator(`[data-testid="editModel"][data-id="${saved.id}"]`).click();
    await page.locator('#model-clear-key').check();
    await click('testModel');
    await page.locator('#model-test-result').filter({ hasText: '401' }).waitFor();
    check(
      'authentication failure is actionable and does not echo credentials',
      !(await page.locator('#model-test-result').textContent()).includes('fixture-'),
    );
    await page.locator('.modal-body').evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await layout('authentication error editor');
    await shot('model-auth-error');
    await page.locator('#model-clear-key').uncheck();
    await page.locator('#model-id').fill('text-only');
    await click('testModel');
    await page
      .locator('#model-test-result.error')
      .filter({ hasText: tr('desktop.models.connectionCheckFailed') })
      .waitFor();
    check(
      'text response is reported as a failed connection check',
      await page.locator('#model-test-result').evaluate((node) => node.classList.contains('error')),
    );
    await shot('model-text-only');
    await page.locator('#model-id').fill('gateway-vision');
    await fillHeader('x-client-id', 'duplicate');
    await click('saveModel');
    await page
      .locator('.modal-error')
      .filter({ hasText: tr('host.headerNamesUnique') })
      .waitFor();
    check('duplicate header names keep the editor open with an inline error', await config.isVisible());
    await rows().last().locator('[data-testid="model:removeHeader"]').click();
    await clearError();
    const before = calls.length;
    delayList = true;
    await click('listModels');
    // click() waits only for UI dispatch, not request completion.
    await page.locator('#model-key').fill('new-key-invalidates-discovery');
    await page.waitForTimeout(850);
    check(
      'stale discovery is discarded after credentials change',
      (await page.locator('#model-options option').count()) === 0 &&
        !(await page.locator('#model-discovery-status').textContent()).includes(
          tr('desktop.models.readingAvailableModels'),
        ),
    );
    check('stale discovery used the original credential snapshot', calls.length > before);
    delayList = false;
    await page.locator('#model-key').fill('');
    await page.locator('#model-url').fill(base + '/chat/v1');
    await page.locator('#model-provider').selectOption('openai-responses');
    check(
      'switching native protocol preserves a custom gateway address',
      (await page.locator('#model-url').inputValue()) === base + '/chat/v1',
    );
    await page.locator('#model-provider').selectOption('openai-completions');
    await page.locator('#model-key').fill('fixture-provider-key');
    await rows().last().locator('[data-testid="model:removeHeader"]').click();
    await click('saveModel');
    await config.waitFor({ state: 'hidden' });
    check(
      'removing a header deletes its stored ciphertext',
      (await readStored()).models.find((model) => model.id === saved.id).headers.length === 1,
    );
    await page.reload();
    await page.waitForSelector('[data-testid="editModel"]');
    check(
      'all three protocol profiles survive renderer reload',
      ['openai-completions', 'openai-responses', 'anthropic-messages'].every((api) =>
        calls.some(
          (call) =>
            call.method === 'POST' &&
            call.api ===
              {
                'openai-completions': 'chat',
                'openai-responses': 'responses',
                'anthropic-messages': 'claude',
              }[api],
        ),
      ),
    );
    const editModel = page.getByTestId('editModel').first();
    await editModel.press('Enter');
    await config.waitFor({ state: 'visible' });
    await page.keyboard.press('Tab');
    check(
      'keyboard focus stays within model dialog',
      await page.evaluate(() => !!document.activeElement.closest('.modal.model')),
    );
    await page.keyboard.press('Escape');
    await config.waitFor({ state: 'hidden' });
    await waitFor(() => editModel.evaluate((element) => element === document.activeElement));
    check(
      'Escape restores keyboard focus to the model editor trigger',
      await editModel.evaluate((element) => element === document.activeElement),
    );
    check('all provider fixture requests complete without server errors', errors.length === 0);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
