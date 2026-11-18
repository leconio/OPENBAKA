import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';

// Real desktop conversation, configured real model, real Host tools and public
// websites. A separate profile disables ADB discovery; no phone or IM data is
// loaded, and the user's profile is never modified. References are fetched by
// the verifier AFTER the App tasks, and are not supplied to the model.
const root = path.resolve('.');
const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
const out = path.resolve(process.env.KAKA_TEST_OUT || `artifacts/qa/web-live/${stamp}`);
const dataDir = path.resolve(`.kaka/web-live/${stamp}`);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
await fs.copyFile(import.meta.filename, path.join(out, 'test-source.mjs'));
const userState = JSON.parse(
  await fs.readFile(path.join(process.env.APPDATA, 'OPENBAKA/host/state.json'), 'utf8'),
);
const configured = userState.models.find((item) => item.id === userState.selectedModel);
assert.ok(configured, 'Configure a model in OPENBAKA first');
assert.ok(
  !configured.encryptedKey &&
    !(configured.headers || []).some((h) => h.enabled !== false && h.encryptedValue),
  'This test reuses only the existing unauthenticated local model route',
);
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
await fs.copyFile('dist/build-manifest.json', path.join(out, 'build-manifest.json'));
for (const item of [...manifest.sources, ...manifest.files])
  assert.equal(sha(await fs.readFile(item.file)), item.sha256, `Frozen ${item.file}`);
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    schemaVersion: 3,
    onboardingDone: true,
    settings: {
      language: 'zh-CN',
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      notifications: false,
      adbPath: path.join(dataDir, 'no-phone-access.exe'),
    },
    models: [configured],
    selectedModel: configured.id,
    selectedDevices: [],
    tasks: [],
    sessions: [],
    schedules: [],
  }),
);
const cases = [
  {
    name: 'search-engine',
    prompt:
      '请用网页搜索引擎搜索关键词“Python PEP 20 Tim Peters”，返回你实际看到的前三条相关搜索结果的标题和网址，再打开官方结果核对作者。请把搜索结果页的原始 HTML 一并作为文件发给我，以便核对。不要直接猜官网网址代替搜索；如果搜索引擎拦截了请求，请如实说明。只通过这台电脑联网完成，不操作手机。',
  },
  {
    name: 'search',
    prompt:
      '请在网上搜索关于 Python “The Zen of Python”的官方资料，找出作者、收录它的 PEP 编号，并给出你实际访问过的官方来源网址。请真实联网查询，不要只凭记忆回答。只通过这台电脑联网完成，不操作手机。',
  },
  {
    name: 'read',
    url: 'https://www.iana.org/help/example-domains',
    prompt:
      '请实际读取 https://www.iana.org/help/example-domains ，用中文说明这个页面的用途、维护组织，以及示例域名能否注册或转让。请把读到的原始网页 HTML 作为文件发给我，方便核对。只通过这台电脑联网完成，不操作手机。',
  },
  {
    name: 'download',
    url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
    prompt:
      '帮我下载这个 PDF 并把文件发给我：https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf 。请确认拿到的是 PDF 文件。只通过这台电脑联网完成，不操作手机。',
  },
].filter((item) => {
  const selected = process.argv.find((arg) => arg.startsWith('--case='))?.slice(7);
  return selected ? item.name === selected : item.name !== 'search-engine';
});
assert.ok(cases.length, 'Unknown test case');
const receipt = {
  scope:
    'Real Windows OPENBAKA UI + configured model + real scripts/public HTTP; unavailable ADB, no phone/IM/personal history',
  sourceSnapshotId: manifest.sourceSnapshotId,
  testSha256: sha(await fs.readFile(import.meta.filename)),
  model: configured.model,
  api: configured.api,
  dataDir,
  out,
  startedAt: new Date().toISOString(),
  syntheticProvider: false,
  phoneAccessDisabled: true,
  cases: [],
  rendererErrors: [],
  references: [],
};
const checkpoint = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
await checkpoint();
const env = { ...process.env, KAKA_DATA_DIR: dataDir, KAKA_NODE: '' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env, timeout: 40000 });
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
try {
  const page = await app.firstWindow();
  page.on('pageerror', (error) => receipt.rendererErrors.push(error.message));
  await page.waitForSelector('.shell');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900));
  const state = () => page.evaluate(() => window.kaka.state());
  assert.equal((await state()).devices?.length || 0, 0, 'No phone may be exposed to this test');
  for (const item of cases) {
    const entry = { name: item.name, prompt: item.prompt, startedAt: new Date().toISOString() };
    receipt.cases.push(entry);
    await checkpoint();
    console.log(JSON.stringify({ case: item.name, event: 'submitting' }));
    // Start a separate conversation to avoid giving later tasks the earlier
    // task's returned content or generated scripts as conversation context.
    const newButton = page.locator('[data-testid="new"]');
    if (await newButton.count()) await newButton.first().click();
    await page.locator('#draft').fill(item.prompt);
    await page.locator('#send-task').click();
    let task;
    const deadline = Date.now() + Number(process.env.KAKA_WEB_TIMEOUT_MS || 240000);
    let previous = '';
    while (Date.now() < deadline) {
      const live = await state();
      task = live.tasks?.find((candidate) => candidate.prompt === item.prompt);
      if (task) {
        const progress = JSON.stringify({ status: task.status, steps: task.steps?.map((step) => step.name) });
        if (progress !== previous) {
          console.log(JSON.stringify({ case: item.name, event: 'progress', ...JSON.parse(progress) }));
          previous = progress;
        }
        entry.lastObserved = task;
        await checkpoint();
        if (
          terminal.has(task.status) ||
          task.status === 'waiting_input' ||
          task.status === 'waiting_confirmation'
        )
          break;
      }
      await delay(1000);
    }
    if (task && !terminal.has(task.status)) {
      entry.interruptedByVerifier = true;
      await page.evaluate((id) => window.kaka.invoke('task.stop', { id }), task.id);
      await delay(500);
      task = (await state()).tasks.find((candidate) => candidate.id === task.id);
    }
    entry.task = task || null;
    delete entry.lastObserved;
    entry.elapsedMs = Date.now() - Date.parse(entry.startedAt);
    entry.taskCompleted = task?.status === 'completed';
    entry.scriptRuns = task?.steps?.filter((step) => step.name === 'node_run') || [];
    entry.actualScriptSucceeded = entry.scriptRuns.some((step) => step.result?.exitCode === 0);
    entry.outputFiles = [];
    for (const file of task?.outputFiles || []) {
      const bytes = await fs.readFile(path.join(dataDir, 'attachments', file.id));
      const savedAs = `${item.name}-${file.id}-${path.basename(file.name || file.filename || 'output')}`;
      await fs.writeFile(path.join(out, savedAs), bytes);
      entry.outputFiles.push({
        ...file,
        savedAs,
        bytes: bytes.length,
        sha256: sha(bytes),
        pdfSignature: bytes.subarray(0, 5).toString() === '%PDF-',
      });
    }
    entry.phoneToolCalls = (task?.steps || [])
      .filter((step) => step.name?.startsWith('mobile_') || step.name === 'select_phones')
      .map((step) => step.name);
    entry.screenshot = `${item.name}.png`;
    await page
      .locator('.messages')
      .evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      })
      .catch(() => {});
    await page.screenshot({ path: path.join(out, entry.screenshot) });
    await checkpoint();
    console.log(
      JSON.stringify({
        case: item.name,
        event: 'finished',
        completed: entry.taskCompleted,
        scriptSucceeded: entry.actualScriptSucceeded,
        outputs: entry.outputFiles.length,
        elapsedMs: entry.elapsedMs,
      }),
    );
  }
  for (const item of cases.filter((value) => value.url)) {
    try {
      const response = await fetch(item.url, { signal: AbortSignal.timeout(30000) });
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.ok(bytes.length < 1024 * 1024, 'Public reference must remain small');
      const reference = {
        case: item.name,
        url: response.url,
        status: response.status,
        bytes: bytes.length,
        sha256: sha(bytes),
      };
      receipt.references.push(reference);
      const entry = receipt.cases.find((value) => value.name === item.name);
      entry.returnedFileMatchesPublicSource =
        response.ok && entry.outputFiles.some((file) => file.sha256 === reference.sha256);
      await fs.writeFile(
        path.join(out, `reference-${item.name}.${item.name === 'download' ? 'pdf' : 'html'}`),
        bytes,
      );
    } catch (error) {
      receipt.references.push({ case: item.name, error: error.message });
    }
  }
  for (const item of [...manifest.sources, ...manifest.files])
    assert.equal(sha(await fs.readFile(item.file)), item.sha256, `Unchanged frozen ${item.file}`);
  receipt.frozenSourceVerified = true;
  receipt.finishedAt = new Date().toISOString();
  receipt.reviewRequired = true;
  await checkpoint();
  console.log(
    JSON.stringify({
      event: 'complete',
      out,
      results: receipt.cases.map((item) => ({
        name: item.name,
        completed: item.taskCompleted,
        returnedFileMatchesPublicSource: item.returnedFileMatchesPublicSource,
      })),
    }),
  );
} catch (error) {
  receipt.error = error.stack;
  await checkpoint();
  throw error;
} finally {
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 });
    })
    .catch(() => {});
  await app.close();
}
