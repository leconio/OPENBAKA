import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Synthetic business records, actual selected model/Host/DSH/file tools. The
// two fault scenarios delay a dependency, never replace a model/tool result.
export async function verifyConversationBusiness({
  host,
  workspace,
  out,
  receipt,
  channelRoute,
  read,
  hash,
  runCase,
  until,
  finished,
  getCurrent,
}) {
  const sales = [
    ['2026-11-01', 'Pencil', 3, 2.5],
    ['2026-11-01', 'Notebook', 2, 12],
    ['2026-11-02', 'Pencil', 5, 2.5],
    ['2026-11-02', 'Tea', 4, 9.9],
    ['2026-11-03', 'Notebook', 1, 12],
    ['2026-11-03', 'Tea', -1, 9.9],
  ];
  const csv = 'date,product,quantity,unitPrice\n' + sales.map((row) => row.join(',')).join('\n') + '\n';
  await fs.writeFile(path.join(workspace, 'inputs/sales.csv'), csv);
  const warehouse = 'sku,quantity\nSKU-A,3\nSKU-B,4\nSKU-A,2\n';
  await fs.writeFile(path.join(workspace, 'inputs/warehouse.csv'), warehouse);
  const expected = new Map();
  for (const [, product, quantity, price] of sales) {
    const row = expected.get(product) || { product, units: 0, revenueCents: 0 };
    row.units += quantity;
    row.revenueCents += quantity * Math.round(price * 100);
    expected.set(product, row);
  }
  const expectedProducts = [...expected.values()]
    .sort((a, b) => b.revenueCents - a.revenueCents)
    .map(({ product, units, revenueCents }) => ({ product, units, revenue: revenueCents / 100 }));
  const kpis = {
    rowCount: sales.length,
    totalUnits: sales.reduce((sum, row) => sum + row[2], 0),
    totalRevenue: [...expected.values()].reduce((sum, row) => sum + row.revenueCents, 0) / 100,
  };
  receipt.businessData =
    'Isolated synthetic retail/warehouse CSV records, actual model decisions and native execution; no customer data or real IM send';

  await runCase('business-agreed-plan-to-real-sales-report', async () => {
    const accepted = await host.enqueue({
      prompt:
        '先讨论方案，暂时不要操作文件或手机。假设销售 CSV 有 date、product、quantity、unitPrice 四列。我想按商品汇总，JSON 顶层用数组，每项只含 product、units、revenue，按 revenue 降序，金额按分计算再转回元。请你为报告选一个明确的 reports/英文小写文件名.json 路径，并说明口径，然后等我说开始。',
    });
    const plan = host.state.tasks.find((row) => row.id === accepted.id);
    await until('foreground business plan', () => plan.status === 'completed', 30000);
    assert.equal(plan.executionMode, 'conversation');
    assert.equal(getCurrent().tools.length, 0);
    const filenames = [...new Set(plan.result.match(/reports\/[a-z0-9_-]+\.json/gi) || [])];
    assert.equal(filenames.length, 1, 'The actual foreground model must agree on one filename');
    const filename = filenames[0];
    const next = await host.enqueue({
      prompt:
        '现在开始，按你刚才的方案处理 inputs/sales.csv，允许读写 workspace。返回刚才约定的那个 JSON 文件，商品名保持原样，不修改输入。',
      sessionId: plan.sessionId,
    });
    const task = host.state.tasks.find((row) => row.id === next.id);
    await finished(task);
    assert.equal(task.coordination.fallback, undefined);
    assert.ok(JSON.stringify(task.conversationHandoff).includes(filename));
    const report = await read(path.join(workspace, filename));
    assert.deepEqual(report, expectedProducts);
    assert.ok(getCurrent().tools.some((row) => row.name === 'node_run' && row.finishedAt && !row.isError));
    getCurrent().agreedPlan = { text: plan.result, filename, report };
    await fs.copyFile(path.join(workspace, filename), path.join(out, 'business-sales-by-product.json'));
  });

  await runCase('business-long-request-preserves-final-execution-instruction', async () => {
    const background =
      '客户说明：商品名称保持原样；历史批次可能存在退货负数；输入文件不可修改；金额单位为元。\n'.repeat(130);
    const tail =
      '最后执行要求：实际读取 workspace 的 inputs/sales.csv，保存可复用 Node 脚本，计算全部行（含退货负数）的行数、净销售数量和净销售额，金额按分计算再转回元。生成并返回 reports/sales-kpis.json，只含 rowCount、totalUnits、totalRevenue 三个数字字段，不修改输入文件。';
    const prompt = '请读完下面的业务背景，最后一段才是本次要执行的要求。\n' + background + '\n' + tail;
    assert.ok(prompt.length > 3500 && prompt.length <= 10000);
    const accepted = await host.enqueue({ prompt });
    const task = host.state.tasks.find((row) => row.id === accepted.id);
    await finished(task);
    assert.equal(task.coordination.action, 'execute');
    assert.equal(task.coordination.fallback, undefined);
    assert.ok(getCurrent().foreground.some((row) => row.message === prompt));
    const report = await read(path.join(workspace, 'reports/sales-kpis.json'));
    assert.deepEqual(report, kpis);
    assert.ok(getCurrent().tools.some((row) => row.name === 'node_run' && row.finishedAt && !row.isError));
    getCurrent().verifiedBusinessReport = report;
    getCurrent().acceptedMessageCharacters = prompt.length;
    await fs.copyFile(
      path.join(workspace, 'reports/sales-kpis.json'),
      path.join(out, 'business-sales-kpis.json'),
    );
  });

  const lessonKey = 'warehouse-quantity-cartons-six-units';
  await runCase('business-relevant-warehouse-lesson-survives-preference-crowding', async () => {
    for (let index = 0; index < 12; index++)
      await host.memory.save('global', {
        key: 'business-generic-preference-' + index,
        kind: 'preference',
        content: '日常回复尽量简短，使用中文。偏好记录 ' + index,
      });
    await host.memory.save('global', {
      key: lessonKey,
      kind: 'lesson',
      content:
        '本隔离演示仓库已核验的数量口径：inputs/warehouse.csv 的 quantity 表示箱数，每箱固定 6 件。计算 totalUnits 时，同一 sku 的箱数相加后必须乘 6。只适用于这个演示仓库，不修改原始数量。',
      tags: ['warehouse', '仓库', 'quantity', '箱数'],
    });
    const nativePrompts = [];
    const actualPrompt = host.memory.prompt.bind(host.memory);
    host.memory.prompt = async (...args) => {
      const value = await actualPrompt(...args);
      nativePrompts.push({ lessonIncluded: value.includes(lessonKey), characters: value.length });
      return value;
    };
    try {
      const accepted = await host.enqueue({
        prompt:
          '按照演示仓库项目已经确认的数量口径，读取 inputs/warehouse.csv，按 sku 汇总库存到 reports/warehouse-units.json。JSON 顶层数组，每项只含 sku 和 totalUnits，按 sku 升序。保存可复用 Node 脚本，返回报告，不修改原始数据。',
      });
      const task = host.state.tasks.find((row) => row.id === accepted.id);
      await finished(task);
      assert.ok(getCurrent().foreground.some((row) => row.memoryKeys?.includes(lessonKey)));
      assert.ok(nativePrompts.some((row) => row.lessonIncluded));
      assert.ok(host.memory.index.command, 'The actual bundled Engram index must be used');
      const report = await read(path.join(workspace, 'reports/warehouse-units.json'));
      assert.deepEqual(report, [
        { sku: 'SKU-A', totalUnits: 30 },
        { sku: 'SKU-B', totalUnits: 24 },
      ]);
      getCurrent().verifiedBusinessReport = report;
      getCurrent().nativeMemoryPrompts = nativePrompts;
      getCurrent().memoryEngine = host.memory.index.command;
      await fs.copyFile(
        path.join(workspace, 'reports/warehouse-units.json'),
        path.join(out, 'business-warehouse-units.json'),
      );
    } finally {
      host.memory.prompt = actualPrompt;
    }
  });

  await runCase('business-closing-correction-precedes-dependent-publication', async () => {
    host.state.wechat.sessionId = null;
    const actualRemember = host.rememberTask.bind(host);
    let injected = false,
      originalId,
      queuedId,
      correction;
    host.rememberTask = async (task, result) => {
      const value = await actualRemember(task, result);
      if (task.id === originalId && !injected) {
        injected = true;
        await host.wechat.receive(
          '新任务：只读取前一个任务的 reports/inventory-audit.json。确认它已有 skuCount 和 totalUnits 后，把这两个字段原样写到 reports/inventory-publish.json 并返回。不要自行计算或改原报告；原报告缺少字段时明确失败，不生成发布文件。',
          channelRoute,
        );
        const queued = host.state.tasks.find((row) => row.id !== task.id && row.sessionId === task.sessionId);
        queuedId = queued.id;
        await until(
          'dependent job foreground admission',
          () => queued.coordination?.phase === 'ready',
          30000,
        );
        await host.wechat.receive(
          '补充：刚才的 reports/inventory-audit.json 还需加上 totalUnits。请读取 inputs/warehouse.csv，按已确认的箱装口径计算全仓 totalUnits，保留 skuCount 并更新原报告。后面的独立任务必须等这个补充落实后再读取。',
          channelRoute,
        );
        correction = task.updates.at(-1);
        assert.equal(correction.coordination.phase, 'pending');
        getCurrent().boundaryInputAcceptedAt = new Date().toISOString();
      }
      return value;
    };
    try {
      await host.wechat.receive(
        '在 workspace 读取 inputs/warehouse.csv，只核对唯一 sku 数量，生成 reports/inventory-audit.json，当前只写 skuCount 一个字段，暂不汇总库存件数。返回此 JSON，不修改输入。',
        channelRoute,
      );
      const task = host.state.tasks[0];
      originalId = task.id;
      await finished(task);
      assert.equal(injected, true);
      assert.equal(correction.coordination.action, 'steer');
      assert.equal(correction.coordination.fallback, undefined);
      assert.ok(
        Date.parse(correction.receipt.reply.createdAt) >= Date.parse(task.endedAt),
        'Actual completion-boundary coverage is required',
      );
      const queued = host.state.tasks.find((row) => row.id === queuedId);
      const continuation = host.state.tasks.find(
        (row) => row !== task && row.id !== queuedId && row.sessionId === task.sessionId,
      );
      assert.ok(continuation);
      assert.equal(continuation.status, 'completed');
      assert.equal(queued.status, 'completed');
      assert.ok(Date.parse(continuation.startedAt) >= Date.parse(task.endedAt));
      assert.ok(Date.parse(queued.startedAt) >= Date.parse(continuation.endedAt));
      const audit = await read(path.join(workspace, 'reports/inventory-audit.json'));
      const published = await read(path.join(workspace, 'reports/inventory-publish.json'));
      assert.deepEqual(audit, { skuCount: 2, totalUnits: 54 });
      assert.deepEqual(published, audit);
      getCurrent().order = {
        originalEndedAt: task.endedAt,
        correctionDecidedAt: correction.receipt.reply.createdAt,
        continuationStartedAt: continuation.startedAt,
        continuationEndedAt: continuation.endedAt,
        independentStartedAt: queued.startedAt,
      };
      getCurrent().verifiedBusinessReport = published;
      await fs.copyFile(
        path.join(workspace, 'reports/inventory-publish.json'),
        path.join(out, 'business-inventory-publish.json'),
      );
    } finally {
      host.rememberTask = actualRemember;
    }
  });

  await runCase('actual-model-answers-during-stalled-memory-read', async () => {
    const actualSearch = host.memory.search.bind(host.memory);
    let release;
    const stalled = new Promise((resolve) => {
      release = resolve;
    });
    host.memory.search = (...args) => (args[2]?.limit === 4 ? stalled : actualSearch(...args));
    const started = performance.now();
    try {
      const accepted = await host.enqueue({
        prompt: '现在只聊天，不操作文件和手机：我在你执行工作期间还能继续提问吗？用一句话回答。',
      });
      const task = host.state.tasks.find((row) => row.id === accepted.id);
      await until('real foreground answer despite stalled memory', () => task.status === 'completed', 20000);
      assert.equal(task.executionMode, 'conversation');
      assert.equal(task.coordination.fallback, undefined);
      assert.equal(getCurrent().tools.length, 0);
      assert.ok(getCurrent().foreground.some((row) => row.memoryUnavailable === true));
      getCurrent().faultInjection =
        'Foreground memory read remains pending; actual model generation and reply are unchanged';
      getCurrent().responseWithStalledMemoryMs = Math.round(performance.now() - started);
      assert.ok(
        getCurrent().responseWithStalledMemoryMs < 15000,
        'A stalled memory lookup must not hold up a real model reply',
      );
    } finally {
      host.memory.search = actualSearch;
      release([]);
    }
  });

  await runCase('actual-model-and-sales-task-progress-during-stalled-channel-send', async () => {
    host.state.wechat.sessionId = null;
    const actualSend = host.wechat.sendText.bind(host.wechat);
    let release,
      firstId,
      held = false,
      sendAttempts = 0;
    const stalled = new Promise((resolve) => {
      release = resolve;
    });
    host.wechat.sendText = async (route, text) => {
      const first = host.state.tasks.find((row) => row.id === firstId);
      if (first?.receipt.reply?.text === text) {
        sendAttempts++;
        if (!held) {
          held = true;
          await stalled;
        }
      }
      return actualSend(route, text);
    };
    try {
      await host.wechat.receive(
        '现在只聊天：我能随时问你进度吗？用一句话回答，不操作文件或手机。',
        channelRoute,
      );
      const first = host.state.tasks[0];
      firstId = first.id;
      await until('natural reply enters delayed transport', () => held, 30000);
      const enteredAt = Date.now();
      await host.wechat.receive(
        '读取 workspace 的 inputs/sales.csv，计算全部行含退货的净销售额，金额按分计算再转回元。写并返回 reports/delivery-health.json，JSON 只含 totalRevenue 一个数字字段。不修改输入。',
        channelRoute,
      );
      const task = host.state.tasks.find((row) => row.id !== first.id && row.sessionId === first.sessionId);
      await until(
        'next real foreground decision while first send waits',
        () => task.coordination?.phase === 'ready',
        15000,
      );
      assert.equal(task.coordination.action, 'execute');
      assert.equal(task.coordination.fallback, undefined);
      assert.equal(first.receipt.reply.delivery, 'sending');
      getCurrent().nextDecisionDuringStalledSendMs = Date.now() - enteredAt;
      await finished(task);
      await host.dialogue.idle();
      assert.equal(first.receipt.reply.delivery, 'unknown');
      const report = await read(path.join(workspace, 'reports/delivery-health.json'));
      assert.deepEqual(report, { totalRevenue: kpis.totalRevenue });
      release();
      await delay(20);
      assert.equal(first.receipt.reply.delivery, 'unknown');
      assert.equal(sendAttempts, 1);
      getCurrent().faultInjection =
        'One synthetic channel send stalls beyond the production deadline; model and file tools remain actual';
      getCurrent().verifiedBusinessReport = report;
      getCurrent().uncertainSendAttempts = sendAttempts;
    } finally {
      host.wechat.sendText = actualSend;
      release();
    }
  });
  assert.equal(hash(await fs.readFile(path.join(workspace, 'inputs/sales.csv'))), hash(Buffer.from(csv)));
  assert.equal(
    hash(await fs.readFile(path.join(workspace, 'inputs/warehouse.csv'))),
    hash(Buffer.from(warehouse)),
  );
}
