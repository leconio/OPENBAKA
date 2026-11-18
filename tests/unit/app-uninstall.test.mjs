import test from 'node:test';
import assert from 'node:assert/strict';
import { AppSetup, installSkillId } from '../../packages/host/src/app-setup.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

const serial = 'synthetic-phone',
  packageName = 'org.example.target',
  name = 'Example Travel';
function fixture({
  prompt = '卸载 Example Travel 后重新安装',
  button = 'Uninstall',
  inventoryName = name,
  compose = false,
  dialogOwner = 'com.android.packageinstaller',
} = {}) {
  let installed = true,
    dialog = false,
    pageName = name,
    sequence = 0,
    uncertain = false;
  const clicks = [],
    task = { id: 'uninstall-unit', source: 'desktop', prompt, updates: [] };
  const device = {
    identity: async () => 'same-hardware',
    shell: async (args) => {
      if (args[1] === 'get-current-user') return '0';
      if (args[1] === 'start') {
        dialog = false;
        return 'Status: ok';
      }
      if (args[1] === 'package') return 'package:com.android.vending';
      throw Error('Unexpected synthetic shell action');
    },
    getDeviceInfo: async () => ({ manufacturer: 'Generic' }),
    getAppInfo: async (_s, pkg) => ({ installed, packageName: pkg, versionName: '1.0', versionCode: '1' }),
  };
  const mobile = {
    call: async (method, args) => {
      if (method === 'mobile_list_elements_on_screen') {
        const elements = dialog
          ? [
              { text: pageName, type: 'android.widget.TextView' },
              { text: 'Do you want to uninstall this app?', type: 'android.widget.TextView' },
              {
                text: 'OK',
                type: 'android.widget.Button',
                identifier: 'android:id/button1',
                clickable: true,
              },
              {
                text: 'Cancel',
                type: 'android.widget.Button',
                identifier: 'android:id/button2',
                clickable: true,
              },
            ]
          : [
              { text: pageName, type: 'android.widget.TextView' },
              { text: button, type: 'android.widget.Button', clickable: true },
            ];
        return {
          content: [
            {
              type: 'text',
              text:
                'Found these elements on screen: ' +
                JSON.stringify(
                  elements
                    .map((item, i) => ({
                      ...item,
                      ref: '@k' + (++sequence).toString(16) + '_' + i,
                      package: dialog ? dialogOwner : 'com.android.settings',
                      enabled: true,
                      coordinates: { x: 0, y: i * 40, width: 300, height: 30 },
                    }))
                    .flatMap((item, i) =>
                      !dialog && compose && i === 1
                        ? [
                            {
                              ...item,
                              text: '',
                              type: 'android.view.View',
                              coordinates: { x: 0, y: 40, width: 320, height: 40 },
                            },
                            {
                              ...item,
                              ref: item.ref + '1',
                              clickable: false,
                              coordinates: { x: 10, y: 45, width: 200, height: 20 },
                            },
                          ]
                        : [item],
                    ),
                ),
            },
          ],
        };
      }
      assert.equal(method, 'mobile_click_on_screen_at_coordinates');
      clicks.push(args);
      if (dialog) {
        if (!uncertain) installed = false;
        else return { isError: true };
      } else dialog = true;
      return { content: [] };
    },
  };
  const setup = new AppSetup({
    device,
    mobile,
    appInfo: {
      get: async (_s, query) => ({
        matched: true,
        installed,
        packageName: query.packageName || packageName,
        name: inventoryName,
      }),
    },
  });
  const ctx = { signal: new AbortController().signal, save: async () => {}, act: async (fn) => fn(() => {}) };
  const start = () => setup.run(task, 'mobile_uninstall_app', { device: serial, packageName }, ctx);
  const action = (args) => setup.run(task, 'mobile_uninstall_action', { device: serial, ...args }, ctx);
  const ref = (view, index) => JSON.parse(view.screen.content[0].text.split('screen: ')[1])[index].ref;
  return {
    task,
    setup,
    start,
    action,
    ref,
    clicks,
    device,
    setPageName: (value) => {
      pageName = value;
    },
    setUncertain: (value) => {
      uncertain = value;
    },
    setInstalled: (value) => {
      installed = value;
    },
  };
}

test('uninstall and reinstall share native state and clear stale install receipts', async () => {
  const f = fixture();
  f.task.appSetup = { sources: { packageName }, installation: { packageName, status: 'installed' } };
  const first = await f.start();
  const dialog = await f.action({ action: 'uninstall', ref: f.ref(first, 1) });
  assert.equal((await f.action({ action: 'confirm', ref: f.ref(dialog, 2) })).status, 'uninstalled');
  assert.equal(f.task.appSetup.installation, undefined);
  assert.equal(f.task.appSetup.sources, undefined);
  assert.equal(
    (
      await f.setup.run(
        f.task,
        'mobile_install_app',
        { device: serial, appName: name, packageName },
        { signal: new AbortController().signal, save: async () => {}, act: async (fn) => fn(() => {}) },
      )
    ).currentSource.id,
    'play',
  );
});
test('an app without a launcher label does not require a user-supplied technical name', async () => {
  const f = fixture({ inventoryName: null, prompt: '继续之前的计划' });
  const first = await f.start();
  assert.equal(first.status, 'ready');
  assert.ok(first.screen);
  assert.equal((await f.action({ action: 'uninstall', ref: f.ref(first, 1) })).status, 'confirming');
});
test('the helper does not use keyword matching to decide whether a model operation is allowed', async () => {
  const f = fixture({ prompt: '照刚才说的处理' });
  assert.equal((await f.start()).status, 'ready');
});
test('direct uninstall uses the native package operation and verifies actual absence', async () => {
  const f = fixture();
  let call;
  f.device.adb = async (args) => {
    call = args;
    f.setInstalled(false);
    return 'Success';
  };
  const result = await f.start();
  assert.equal(result.status, 'uninstalled');
  assert.deepEqual(call, ['shell', 'pm', 'uninstall', '--user', '0', packageName]);
  assert.ok(result.verifiedAt);
});
test('an uncertain UI result is returned to the model without a false native success', async () => {
  const f = fixture();
  const first = await f.start();
  const dialog = await f.action({ action: 'uninstall', ref: f.ref(first, 1) });
  f.setUncertain(true);
  const uncertain = await f.action({ action: 'confirm', ref: f.ref(dialog, 2) });
  assert.equal(uncertain.status, 'verification_required');
  assert.equal(uncertain.actionResult.isError, true);
  assert.equal(f.clicks.length, 2);
  assert.equal((await f.action({ action: 'check' })).status, 'verification_required');
  f.setInstalled(false);
  assert.equal((await f.action({ action: 'check' })).status, 'uninstalled');
});
test('the helper can process a reinstalled app without a one-shot permission marker', async () => {
  const f = fixture();
  const first = await f.start();
  const dialog = await f.action({ action: 'uninstall', ref: f.ref(first, 1) });
  await f.action({ action: 'confirm', ref: f.ref(dialog, 2) });
  f.setInstalled(true);
  assert.equal((await f.start()).status, 'ready');
});
test('reading install-app does not disable ordinary phone actions or other skills', () => {
  const host = Object.create(AppHost.prototype);
  host.assertTaskPhoneIdentity = () => {};
  const task = { skillsUsed: [{ id: installSkillId }], devices: { deviceIds: [serial] }, serial };
  assert.equal(
    host.phoneArguments(task, 'mobile_launch_app', { device: serial, packageName }).device,
    serial,
  );
  assert.equal(
    host.phoneArguments(task, 'mobile_click_on_screen_at_coordinates', { device: serial, x: 10, y: 20 })
      .device,
    serial,
  );
});
