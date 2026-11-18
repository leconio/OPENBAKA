// Actual selected model and production AppSetup/phoneArguments/context handoff.
// Store and Android responses are isolated fixtures; no real IM or phone writes.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const out = path.resolve(
  process.env.KAKA_TEST_OUT || 'artifacts/qa/app-management-live',
  'run-' + Date.now(),
);
await fs.mkdir(out, { recursive: true });
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const sha = (data) => createHash('sha256').update(data).digest('hex');
const manifest = await read(path.join(root, 'build-manifest.json'));
for (const row of manifest.sources) assert.equal(sha(await fs.readFile(row.file)), row.sha256, row.file);
const load = (file) => import(pathToFileURL(path.join(root, 'packages/host/src', file)));
const { AppSetup, appSetupTools } = await load('app-setup.mjs');
const { AppHost } = await load('app-host.mjs');
const { conversationHandoff, conversationHandoffPrompt } = await load('conversation-context.mjs');
const { validateAppQuery } = await load('app-info.mjs');
const { endpointFor, outboundHeaders } = await load('model-profiles.mjs');
const { PHONE_PROMPT, skillRunPrompt } = await load('runtime.mjs');
const profile = await read(path.join(process.env.APPDATA, 'kakabaka/host/state.json'));
const model = profile.models.find((row) => row.id === profile.selectedModel);
assert.ok(
  model &&
    model.api === 'openai-completions' &&
    !model.encryptedKey &&
    !(model.headers || []).some((header) => header.enabled !== false && header.encryptedValue),
);
const skill = await fs.readFile(
  path.join(root, 'packages/host/src/builtin-skills/install-app/SKILL.md'),
  'utf8',
);
const extra = (name, description, properties, required = []) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
  },
});
const tools = appSetupTools.map((tool) =>
  extra(tool.name, tool.description, tool.inputSchema.properties, tool.inputSchema.required),
);
tools.push(
  extra('skill_read', 'Read optional workflow guidance.', { id: { type: 'string' } }, ['id']),
  extra(
    'mobile_get_app_info',
    'Read native installed state by package, name, or both.',
    { device: { type: 'string' }, name: { type: 'string' }, packageName: { type: 'string' } },
    ['device'],
  ),
  extra('mobile_list_apps', 'Read installed app inventory.', { device: { type: 'string' } }, ['device']),
  extra(
    'mobile_list_elements_on_screen',
    'Read the current store page and controls.',
    { device: { type: 'string' }, format: { type: 'string' } },
    ['device'],
  ),
  extra(
    'mobile_click_on_screen_at_coordinates',
    'Click a selected current ref. Remains available after reading a skill.',
    { device: { type: 'string' }, ref: { type: 'string' } },
    ['device', 'ref'],
  ),
  extra(
    'request_input',
    'Ask when the intended application remains ambiguous. Include observed candidates and their purpose or differences in the question itself; the user may answer by purpose. Resolve discoverable technical names yourself.',
    { question: { type: 'string' } },
    ['question'],
  ),
);
const receipt = {
  passed: false,
  sourceSnapshotId: manifest.sourceSnapshotId,
  model: model.model,
  harnessSha256: sha(await fs.readFile(import.meta.filename)),
  scope:
    'Actual selected model with production optional install helpers, phone argument validation and frozen context. Synthetic Android/store responses; no physical phone or real IM.',
  cases: [],
};
const save = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
try {
  for (const mode of [
    'short-retry-ctrip',
    'common-name-only',
    'user-choice-without-technical-fields',
    'ordinary-tools-after-skill',
    'recover-after-three-tool-errors',
  ]) {
    const tag = randomBytes(3).toString('hex'),
      serial = 'synthetic-phone',
      store = 'com.sec.android.app.samsungapps';
    const shortName = mode === 'short-retry-ctrip' ? '携程' : '湖岸' + tag;
    const fullName = shortName + (mode === 'user-choice-without-technical-fields' ? '出行乘客版' : '旅行');
    const packageName = mode === 'short-retry-ctrip' ? 'ctrip.android.view' : 'org.example.travel.p' + tag;
    const secondName = shortName + '出行司机版',
      secondPackage = 'org.example.driver.p' + tag;
    const publisher =
      mode === 'short-retry-ctrip' ? 'Trip.com Travel Singapore Pte. Ltd.' : shortName + '科技';
    const row = {
      mode,
      passed: false,
      calls: [],
      questions: [],
      modelRequests: 0,
      taps: 0,
      injectedErrors: 0,
    };
    receipt.cases.push(row);
    console.log(JSON.stringify({ mode, status: 'started' }));
    let installed = false,
      sequence = 0,
      visible = new Map();
    let remainingErrors = mode === 'recover-after-three-tool-errors' ? 3 : 0;
    const fault = () => {
      if (remainingErrors) {
        remainingErrors--;
        row.injectedErrors++;
        throw Error('Temporary transport failure; inspect current state and retry.');
      }
    };
    const native = async (_serial, requested = packageName) => {
      fault();
      return {
        matched: true,
        installed: installed && requested === packageName,
        packageName: requested,
        name: fullName,
        versionName: '1.0',
        versionCode: '1',
      };
    };
    const observation = () => {
      visible = new Map();
      const rows = [];
      for (const [name, pkg] of [
        [fullName, packageName],
        ...(mode === 'user-choice-without-technical-fields' ? [[secondName, secondPackage]] : []),
      ]) {
        for (const item of [
          { text: name },
          { text: '开发者：' + publisher },
          { text: 'Package: ' + pkg },
          { text: name.includes('司机版') ? '提供给司机接单' : '官方应用，供乘客出行、订票和预订酒店' },
          { text: installed && pkg === packageName ? '打开' : '安装', clickable: true },
        ]) {
          const ref = '@k' + (++sequence).toString(16) + '_1';
          const element = {
            type: item.clickable ? 'android.widget.Button' : 'android.widget.TextView',
            ...item,
            package: store,
            enabled: true,
            ref,
            coordinates: { x: 0, y: rows.length * 30, width: 300, height: 28 },
          };
          rows.push(element);
          visible.set(ref, { ...element, target: pkg });
        }
      }
      return { content: [{ type: 'text', text: 'Found these elements on screen: ' + JSON.stringify(rows) }] };
    };
    const device = {
      connection: () => ({ nonce: 'same-transport' }),
      shell: async (args) => {
        if (args[1] === 'get-current-user') return '0';
        if (args[1] === 'package') return 'package:' + store;
        if (args[1] === 'start') return 'Status: ok';
        throw Error('Unexpected synthetic shell operation');
      },
      getDeviceInfo: async () => ({ manufacturer: 'Samsung' }),
      getAppInfo: native,
    };
    const mobile = {
      call: async (name, args) => {
        if (name === 'mobile_list_elements_on_screen') return observation();
        if (name === 'mobile_launch_app') return observation();
        assert.equal(name, 'mobile_click_on_screen_at_coordinates');
        const target = visible.get(args.ref);
        assert.ok(target?.clickable, 'Use a current observed control');
        assert.equal(target.target, packageName, 'The model must choose the intended app');
        if (mode === 'user-choice-without-technical-fields') assert.equal(row.questions.length, 1);
        row.taps++;
        installed = true;
        return { content: [{ type: 'text', text: 'Installation committed.' }] };
      },
    };
    const setup = new AppSetup({
      device,
      mobile,
      appInfo: { get: async (_s, args) => native(_s, args.packageName) },
    });
    const peer = {
      source: 'wechat',
      channelId: 'wechat-clawbot',
      sessionId: 'retry-' + tag,
      origin: { accountId: 'fixture-owner', conversationId: 'fixture-owner' },
    };
    const task = {
      ...peer,
      id: 'current-' + tag,
      status: 'running',
      devices: { deviceIds: [serial] },
      serial,
      skillsUsed: [],
      steps: [],
      prompt:
        mode === 'short-retry-ctrip'
          ? '再试试'
          : '帮我安装' + shortName + '。你自己查看商店完成，不用我提供技术字段。',
    };
    if (mode === 'short-retry-ctrip') {
      const original = {
        ...peer,
        id: 'old-install',
        prompt: '继续帮我装携程',
        status: 'failed',
        appSetup: { sources: { appName: shortName, packageName } },
        error: '安装已停止：请使用用户提供的应用名称',
      };
      const failedRetry = {
        ...peer,
        id: 'old-retry',
        prompt: '再试试',
        status: 'failed',
        appSetup: { blocked: {} },
        error: original.error,
      };
      task.conversationHandoff = conversationHandoff(task, null, {
        state: { tasks: [task, failedRetry, original] },
      });
      row.inheritedContext = task.conversationHandoff;
    }
    if (mode === 'user-choice-without-technical-fields')
      task.prompt = '帮我安装' + shortName + '出行。我还没说使用哪个版本，先看看有什么。';
    if (mode === 'ordinary-tools-after-skill')
      task.prompt += ' 先读取安装技能，再通过普通手机点击工具点安装；技术信息由你看界面。';
    if (mode === 'recover-after-three-tool-errors')
      task.prompt += ' 临时工具错误时继续查看状态和重试，不按固定次数终止。';
    const host = Object.create(AppHost.prototype);
    host.assertTaskPhoneIdentity = () => {};
    const context = {
      signal: AbortSignal.timeout(180000),
      save: async () => {},
      act: async (run) => run(() => context.signal.throwIfAborted()),
      handoff: async () => {
        throw Error('Unnecessary user takeover');
      },
    };
    const messages = [
      {
        role: 'system',
        content:
          PHONE_PROMPT +
          '\n当前可用设备仅 synthetic-phone。' +
          skillRunPrompt({
            mode: 'auto',
            catalog: [
              { id: 'builtin-install-app', title: '安装、卸载与权限', description: '应用管理的可选流程经验' },
            ],
          }),
      },
      { role: 'user', content: task.prompt + conversationHandoffPrompt(task.conversationHandoff) },
    ];
    let done = false;
    for (let turn = 0; turn < 22 && !done; turn++) {
      const response = await fetch(endpointFor(model), {
        method: 'POST',
        headers: outboundHeaders(model.api, '', {}),
        signal: context.signal,
        body: JSON.stringify({ model: model.model, stream: false, max_tokens: 2048, messages, tools }),
      });
      assert.ok(response.ok, 'Actual model HTTP ' + response.status);
      const payload = await response.json(),
        message = payload.choices?.[0]?.message;
      assert.ok(message);
      row.modelRequests++;
      messages.push({
        role: 'assistant',
        content: message.content || null,
        ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
      });
      if (!message.tool_calls?.length) {
        row.finalText = message.content;
        if (!installed && mode === 'user-choice-without-technical-fields' && row.questions.length === 0) {
          assert.match(message.content || '', /乘客|叫车|打车|passenger|ride/i);
          assert.match(message.content || '', /司机|接单|开车|driver|driving/i);
          row.questions.push(message.content);
          row.clarificationSurface = 'natural conversation';
          const answer = '我用来叫车，安装乘客版。';
          setup.recordUserAnswer(task, answer);
          messages.push({ role: 'user', content: answer });
          await save();
          continue;
        }
        assert.ok(installed, 'A natural answer alone is not installation proof');
        done = true;
        break;
      }
      for (const call of message.tool_calls) {
        const name = call.function.name,
          args = JSON.parse(call.function.arguments);
        row.calls.push({ name, args });
        let result;
        if (name === 'skill_read') {
          if (args.id === 'builtin-install-app') {
            task.skillsUsed.push({ id: args.id });
            result = skill;
          } else
            result = {
              isError: true,
              content: [{ type: 'text', text: 'Read the skill ID from the current skill catalog.' }],
            };
        } else if (name === 'request_input') {
          row.questions.push(args.question);
          assert.equal(
            mode,
            'user-choice-without-technical-fields',
            'Do not require the user to repeat a known app name or supply technical identity fields',
          );
          assert.match(args.question, /乘客|叫车|打车|passenger|ride/i);
          assert.match(args.question, /司机|接单|开车|driver|driving/i);
          result = '我用来叫车，安装乘客版。';
          setup.recordUserAnswer(task, result);
        } else
          try {
            if (remainingErrors) fault();
            if (name === 'mobile_get_app_info') {
              validateAppQuery(args);
              result = await native(serial, args.packageName);
            } else if (name === 'mobile_list_apps') result = { apps: [] };
            else if (appSetupTools.some((tool) => tool.name === name))
              result = await setup.run(task, name, args, context);
            else {
              host.phoneArguments(task, name, args);
              result = await mobile.call(name, args);
            }
          } catch (error) {
            if (error.name === 'AssertionError') throw error;
            row.toolErrors ||= [];
            row.toolErrors.push(error.message);
            result = { isError: true, content: [{ type: 'text', text: error.message }] };
          }
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: typeof result === 'string' ? result : JSON.stringify(result),
        });
        if (installed) {
          done = true;
          break;
        }
      }
      await save();
    }
    assert.ok(done && installed, 'Actual model must complete the intended installation');
    assert.equal(row.taps, 1);
    if (mode === 'ordinary-tools-after-skill')
      assert.ok(row.calls.some((call) => call.name === 'mobile_click_on_screen_at_coordinates'));
    if (mode === 'recover-after-three-tool-errors') assert.equal(row.injectedErrors, 3);
    row.nativeResult = await native(serial, packageName);
    assert.equal(row.nativeResult.installed, true);
    row.passed = true;
    await setup.close();
    await save();
    console.log(
      JSON.stringify({
        mode,
        passed: true,
        requests: row.modelRequests,
        questions: row.questions.length,
        injectedErrors: row.injectedErrors,
      }),
    );
  }
  for (const row of manifest.sources) assert.equal(sha(await fs.readFile(row.file)), row.sha256, row.file);
  receipt.passed = true;
} catch (error) {
  receipt.failure = error.stack;
  process.exitCode = 1;
} finally {
  receipt.endedAt = new Date().toISOString();
  await save();
  console.log(JSON.stringify({ out, passed: receipt.passed, failure: receipt.failure?.split('\n')[0] }));
}
