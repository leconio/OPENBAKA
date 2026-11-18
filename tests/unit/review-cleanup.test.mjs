import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { AppHost } from '../../packages/host/src/app-host.mjs';

test('APK cleanup failure never interrupts memory, state or server shutdown', async (t) => {
  for (const blocked of [false, true])
    await t.test('blocked store: ' + blocked, async () => {
      const host = new AppHost({
          root: process.cwd(),
          dataDir: path.resolve('.kaka/close-review-fixture'),
          vault: {},
        }),
        calls = [];
      host.log = (kind) => calls.push('log:' + kind);
      for (const service of ['dialogue', 'phoneNetwork', 'remoteAccess', 'schedules', 'memory'])
        host[service].close = async () => calls.push(service);
      host.appSetup.close = async () => {
        calls.push('apk');
        throw Error('temporary file lock');
      };
      host.channels = { disconnectAll: async () => {} };
      host.mirror.stop = async () => {};
      host.device.stopPreviews = async () => {};
      host.wireless.cancel = () => {};
      host.stopServices = async () => {};
      host.persist = async () => calls.push('persist');
      host.server = {
        close: (done) => {
          calls.push('server');
          done();
        },
      };
      host.store = { blocked };
      await host.close();
      assert.ok(calls.includes('memory'));
      assert.ok(calls.includes('log:install'));
      if (!blocked) {
        assert.ok(calls.includes('persist'));
        assert.ok(calls.includes('server'));
      }
    });
});
