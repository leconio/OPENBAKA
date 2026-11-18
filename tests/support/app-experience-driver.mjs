import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { observationElements } from '../../packages/host/src/android-observation.mjs';

const read = { name: 'mobile_list_elements_on_screen' };
const back = { name: 'mobile_press_button', args: { button: 'BACK' } };
const tap = (ref) => ({ name: 'mobile_click_on_screen_at_coordinates', args: { ref } });
const scroll = { name: 'mobile_swipe_on_screen', args: { direction: 'up' } };
const select = (reply, pattern) =>
  observationElements({ content: [{ type: 'text', text: reply }] }).find(
    (el) => pattern.test(el.text || el.label) && el.ref?.startsWith('@k'),
  );
const settings = 'com.android.settings';
const calculator = 'com.google.android.calculator';
const font = /^(?:Font size and style|字体大小[与和]样式|字體大小[與和]樣式)$/i;
const fontProof = /^(?:Font style|字体风格|字型風格|字型樣式|字體樣式)$/i;
const overflow = /^(?:More options|More|更多[选選][项項]|更多)$/i;
const theme = /(?:Choose theme|[选择選擇]{2}主[題题])/i;
const themeProof = /^(?:System default|系[统統](?:默认|預設)|Light|[浅淺]色)$/i;

function textParts(value) {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed?.content || (Array.isArray(parsed) && parsed.every((item) => item.type === 'text')))
        return textParts(parsed);
    } catch {}
    return value;
  }
  if (Array.isArray(value)) return value.map(textParts).join('\n');
  if (value?.content) return textParts(value.content);
  if (value?.text) return value.text;
  return JSON.stringify(value || {});
}

function* seek(pattern, initial) {
  let page = initial || (yield read);
  for (let n = 0; n < 4; n++) {
    const found = select(page, pattern);
    if (found) return found;
    page = yield n === 0 ? read : scroll;
  }
  throw Error('Missing live navigation control: ' + pattern);
}

function* open(control, landmark, initial) {
  let current = initial;
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = yield* seek(control, current);
    current = yield tap(target.ref);
    if (select(current, landmark)) return current;
    current = yield read;
    if (select(current, landmark)) return current;
    assert.ok(select(current, control), 'Unexpected live page after tapping');
  }
  throw Error('Could not verify navigation to ' + landmark);
}

function* finish(packageName, title, anchor, current, replaceId) {
  const goal = select(current, anchor) || select(yield read, anchor);
  assert.ok(goal?.text, 'The destination needs a live text anchor');
  const args = {
    packageName,
    title,
    target: { text: goal.text, ...(goal.identifier ? { identifier: goal.identifier } : {}) },
    replaceId,
  };
  const report = yield { name: 'mobile_report_app_experience', args };
  assert.match(report, /"eligible":true/, 'Host declined to learn: ' + report.slice(0, 140));
  return goal.text;
}

function followCase(name) {
  return (
    name.includes('repeat') ||
    name.endsWith('from-menu') ||
    name.endsWith('different-start') ||
    name.endsWith('page-changed-before-step')
  );
}

function* script(name, previous) {
  const setting = name.startsWith('settings');
  const pkg = setting ? settings : calculator;
  const title = setting ? '打开字体大小和样式设置' : '打开计算器主题选项';
  const anchor = setting ? fontProof : themeProof;
  if (followCase(name)) {
    const tool = 'mobile_reuse_app_experience';
    const guide = (step) => ({ name: tool, args: { id: previous, step } });
    let current = yield guide();
    let result = JSON.parse(current.split('\n')[0]);
    assert.equal(result.completed, 0, 'Inspecting the experience must not send any gesture');
    if (name.endsWith('page-changed-before-step')) {
      assert.equal(result.status, 'step_ready');
      current = yield guide(result.next.step);
      result = JSON.parse(current.split('\n')[0]);
      assert.equal(result.status, 'page_changed');
      assert.equal(result.outcome, 'not_sent');
      assert.equal(result.completed, 0);
      const display = yield { name: 'mobile_open_settings', args: { section: 'display' } };
      const verified = yield* open(font, anchor, display);
      return select(verified, anchor).text;
    }
    if (!name.endsWith('different-start')) {
      while (result.status === 'step_ready') {
        current = yield guide(result.next.step);
        result = JSON.parse(current.split('\n')[0]);
      }
      assert.equal(result.status, 'reached', 'Could not reach the saved destination');
      return select(current, anchor)?.text || title;
    }
    assert.equal(result.status, 'page_changed');
    const display = yield { name: 'mobile_open_settings', args: { section: 'display' } };
    return yield* finish(pkg, title, anchor, yield* open(font, anchor, display));
  }
  if (setting) {
    yield* open(font, anchor);
    const restored = yield back;
    return yield* finish(pkg, title, anchor, yield* open(font, anchor, restored));
  }
  let expanded = yield* open(overflow, theme);
  if (name.endsWith('position-menu')) {
    assert.ok(select(expanded, theme));
    return '菜单已展开';
  }
  const restored = yield back;
  expanded = yield* open(overflow, theme, restored);
  return yield* finish(pkg, title, anchor, yield* open(theme, anchor, expanded));
}

export async function appExperienceDriver(serial) {
  let turn, testCase;
  const errors = [];
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks));
      const tools = input.tools || [];
      if (!tools.some((item) => item.function?.name.endsWith(read.name))) {
        const decision = tools.find((item) => item.function?.name === 'conversation_decision');
        const appExperienceId = testCase && followCase(testCase.name) ? testCase.id : '';
        if (decision && appExperienceId)
          assert.ok(decision.function.parameters.properties.appExperienceId.enum.includes(appExperienceId));
        const content = JSON.stringify({
          action: 'execute',
          reply: '正在查看指定页面。',
          appExperienceId,
          memories: [],
        });
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }),
        );
        return;
      }
      assert.ok(testCase, 'No fixture task selected');
      if (!turn) {
        const first = textParts(input.messages.findLast((row) => row.role === 'user')?.content);
        if (followCase(testCase.name))
          assert.ok(first.includes(testCase.id), 'Matched route missing from the worker context');
        turn = script(testCase.name, testCase.id);
      }
      const last = input.messages.at(-1);
      const { done, value } = turn.next(last.role === 'tool' ? textParts(last.content) : undefined);
      let delta = { role: 'assistant', content: value };
      if (!done) {
        if (value.name === 'mobile_reuse_app_experience' && value.args.step && testCase.beforeGuideStep) {
          const changePage = testCase.beforeGuideStep;
          testCase.beforeGuideStep = null;
          await changePage();
        }
        const tool = tools.find((item) => item.function?.name.endsWith(value.name));
        assert.ok(tool, 'Missing tool ' + value.name);
        delta = {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: randomUUID(),
              type: 'function',
              function: {
                name: tool.function.name,
                arguments: JSON.stringify({
                  ...(!value.name.startsWith('app_experience_') ? { device: serial } : {}),
                  ...value.args,
                }),
              },
            },
          ],
        };
      }
      const frame = (change, finish_reason = null) =>
        `data: ${JSON.stringify({
          id: 'experience-driver',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'experience-driver',
          choices: [{ index: 0, delta: change, finish_reason }],
        })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(frame(delta) + frame({}, done ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch (error) {
      errors.push(error.message);
      if (res.destroyed) return;
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    start(name, id, beforeGuideStep) {
      testCase = { name, id, beforeGuideStep };
      turn = null;
    },
    errors,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
