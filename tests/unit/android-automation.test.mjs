import assert from 'node:assert/strict';
import test from 'node:test';
import { AndroidAutomation } from '../../packages/host/src/android-automation.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';

const socket = 'localabstract:mobilecli-server';
const tool = 'mobile_list_elements_on_screen';

function fixture() {
  const commands = [];
  const forwards = new Map([
    [10001, ['other', socket]],
    [10002, ['phone', 'localabstract:scrcpy']],
  ]);
  const connection = { transportId: '7' };
  const state = { connection, process: null };
  const device = {
    connection: () => state.connection,
    forwardList: async () =>
      [...forwards].map(([port, [serial, target]]) => `${serial} tcp:${port} ${target}`).join('\n'),
    adb: async ([operation, value, port], options) => {
      assert.equal(options.connection, connection);
      commands.push([operation, value, port]);
      if (operation === 'forward') {
        assert.equal(value, '--remove');
        forwards.delete(Number(port.slice(4)));
        return '';
      }
      const process = state.process;
      if (value.startsWith('rows=$(ps '))
        return process && value.includes(`--idle-timeout-ms=${process.idleMs}"`) ? '881\n' : '';
      if (value.includes('kill -TERM')) {
        assert.match(value, /\/proc\/881\/cmdline/);
        assert.match(value, /\/proc\/881\/stat[^\n]*'35260'/);
        assert.match(value, /kill -TERM 881\b/);
        if (process?.changed) return '';
        state.process = null;
        return 'stopped\n';
      }
      if (value.includes('echo running')) return '';
      if (value.includes('/proc/881/stat')) return '35260\n';
      assert.fail('Unexpected ADB command');
    },
  };
  const automation = new AndroidAutomation(device, { report: (error) => assert.fail(error.message) });
  return { automation, commands, forwards, state };
}

test('automation cleanup stops only our current Android process and matching ADB forward', async () => {
  const { automation, commands, forwards, state } = fixture();
  await automation.before('phone');
  state.process = { idleMs: automation.idleMs };
  forwards.set(10003, ['phone', socket]);
  await automation.release();
  assert.equal(state.process, null);
  assert.equal(automation.active, false);
  assert.deepEqual([...forwards.keys()], [10001, 10002]);
  assert.deepEqual(
    commands.filter(([op]) => op === 'forward'),
    [['forward', '--remove', 'tcp:10003']],
  );
});

test('a borrowed server, a recycled PID or a replaced device connection is left alone', async () => {
  const { automation, commands, forwards, state } = fixture();
  forwards.set(10003, ['phone', socket]);
  state.process = { idleMs: automation.idleMs + 1 };
  await automation.before('phone');
  await automation.release();
  assert.equal(
    commands.some(([, cmd]) => cmd.includes('kill')),
    false,
  );
  await automation.before('phone');
  state.process = { idleMs: automation.idleMs, changed: true };
  await automation.release();
  assert.equal(forwards.has(10003), true);
  assert.ok(state.process);
  await automation.before('phone');
  state.connection = { transportId: '8' };
  const count = commands.length;
  await automation.release();
  assert.equal(commands.length, count);
  assert.equal(automation.active, false);
});

test('automation releases the process while leaving ambiguous forwards in place', async () => {
  const { automation, forwards, state } = fixture();
  await automation.before('phone');
  state.process = { idleMs: automation.idleMs };
  forwards.set(10003, ['phone', socket]);
  forwards.set(10004, ['phone', socket]);
  await automation.release();
  assert.equal(state.process, null);
  assert.deepEqual([...forwards.keys()], [10001, 10002, 10003, 10004]);
});

test('MobileClient serializes release behind real tool completion and before the next call', async () => {
  const sent = Promise.withResolvers(),
    first = Promise.withResolvers(),
    stopped = Promise.withResolvers();
  const events = [];
  const client = new MobileClient({});
  client.client = {
    callTool: async ({ arguments: { device } }) => {
      events.push(device);
      if (device === 'first') {
        sent.resolve();
        await first.promise;
      }
      return { content: [] };
    },
  };
  client.androidAutomation = {
    active: true,
    before: async () => {},
    release: async () => {
      events.push('release');
      await stopped.promise;
    },
  };
  const initial = client.call(tool, { device: 'first' });
  await sent.promise;
  const releasing = client.releaseAutomation();
  const next = client.call(tool, { device: 'next' });
  assert.deepEqual(events, ['first']);
  first.resolve();
  await initial;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ['first', 'release']);
  stopped.resolve();
  await Promise.all([releasing, next]);
  assert.deepEqual(events, ['first', 'release', 'next']);
});
