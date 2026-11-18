import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommandRegistry } from '../../packages/host/src/commands/registry.mjs';
import { handle as handleDeviceCommand } from '../../packages/host/src/commands/device.mjs';
import { handle as handleSystemCommand } from '../../packages/host/src/commands/system.mjs';
import {
  methods as modelMethods,
  handle as handleModelCommand,
} from '../../packages/host/src/commands/model.mjs';
import {
  methods as onboardingMethods,
  handle as handleOnboardingCommand,
} from '../../packages/host/src/commands/onboarding.mjs';

test('command registry rejects duplicate methods', () => {
  assert.throws(
    () =>
      createCommandRegistry([
        { methods: ['same'], handle() {} },
        { methods: ['same'], handle() {} },
      ]),
    /Duplicate host command/,
  );
});

test('model and onboarding command groups are registered with the host dispatcher shape', () => {
  const registry = createCommandRegistry([
    { methods: modelMethods, handle: handleModelCommand },
    { methods: onboardingMethods, handle: handleOnboardingCommand },
  ]);
  for (const method of [...modelMethods, ...onboardingMethods]) assert.ok(registry.has(method), method);
  assert.equal(registry.has('model.unknown'), false);
  assert.equal(registry.has('onboarding.unknown'), false);
});

test('registry dispatch passes the host, method and arguments through unchanged', () => {
  const host = { id: 'host' };
  const args = { value: 1 };
  let received;
  const registry = createCommandRegistry([
    {
      methods: ['demo.run'],
      handle: (target, method, input) => {
        received = { target, method, input };
        return 'result';
      },
    },
  ]);
  assert.equal(registry.get('demo.run')(host, args), 'result');
  assert.deepEqual(received, { target: host, method: 'demo.run', input: args });
});

test('service restart runs while idle and waits for confirmation if it would interrupt work', async () => {
  const calls = [];
  const host = {
    state: { tasks: [{ status: 'completed' }] },
    stopServices: async () => calls.push('stop'),
    startServices: async () => calls.push('start'),
  };
  await handleSystemCommand(host, 'service.restart');
  assert.deepEqual(calls.splice(0), ['stop', 'start']);
  host.state.tasks.push({ status: 'queued' });
  assert.deepEqual(await handleSystemCommand(host, 'service.restart'), { confirmationRequired: true });
  assert.deepEqual(calls, []);
  await handleSystemCommand(host, 'service.restart', { confirmed: true });
  assert.deepEqual(calls.splice(0), ['stop', 'start']);
  host.state.tasks.pop();
  host.manual = true;
  assert.deepEqual(await handleSystemCommand(host, 'service.restart'), { confirmationRequired: true });
  assert.deepEqual(calls, []);
});

test('disconnecting a wireless phone waits only for work using that phone', async () => {
  const calls = [];
  const serial = '192.0.2.2:5555';
  const host = {
    state: {
      serial: 'usb-demo',
      tasks: [
        { status: 'running', devices: { deviceIds: ['usb-demo'] } },
        { status: 'completed', serial },
      ],
    },
    manual: true,
    device: { disconnect: async (target) => calls.push(target) },
    refreshDevices: async () => [],
  };
  await handleDeviceCommand(host, 'device.disconnect', { serial });
  assert.deepEqual(calls.splice(0), [serial]);
  host.state.tasks[0].devices.deviceIds.push(serial);
  assert.deepEqual(await handleDeviceCommand(host, 'device.disconnect', { serial }), {
    confirmationRequired: true,
  });
  assert.deepEqual(calls, []);
  await handleDeviceCommand(host, 'device.disconnect', { serial, confirmed: true });
  assert.deepEqual(calls.splice(0), [serial]);
  host.state.tasks[0].devices.deviceIds.pop();
  host.takeoverRequest = { serial };
  assert.deepEqual(await handleDeviceCommand(host, 'device.disconnect', { serial }), {
    confirmationRequired: true,
  });
  await assert.rejects(handleDeviceCommand(host, 'device.disconnect', { serial: 'usb-demo' }));
  assert.deepEqual(calls, []);
});
