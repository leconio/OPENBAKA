import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeviceCredentialPrompt as nativePrompt } from '../../packages/host/src/android-credential-prompt.mjs';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { PhoneUnlocks } from '../../packages/host/src/unlock.mjs';

const owner = 'com.samsung.android.biometrics.app.setting';
const focus = `mCurrentFocus=Window{abc123 u0 ${owner}/.ConfirmCredentialActivity}`;
const trustedUids = { [owner]: 1000, 'com.android.settings': 1000 };
function windows(
  focus,
  packageName = /u\d+ ([^/}]+)/.exec(focus)?.[1],
  uid = trustedUids[packageName] ?? 12000,
) {
  return `${focus}\n  Window #0 ${focus.replace('mCurrentFocus=', '')}:\n    mOwnerUid=${uid} showForAllUsers=false package=${packageName} appop=NONE\n`;
}
const parseDeviceCredentialPrompt = (xml, focus) => nativePrompt(xml, windows(focus), trustedUids);
const node = (id, attrs = '') =>
  `<node package="${owner}" resource-id="${owner}:id/${id}" class="${id === 'lockPassword' ? 'android.widget.EditText' : 'android.widget.Button'}" enabled="true" bounds="[10,20][100,80]" ${attrs}/>`;
const hierarchy = (...nodes) => `<hierarchy>${nodes.join('')}</hierarchy>`;
const xml = hierarchy(
  node('lockPassword', 'password="true" focused="true" text="SYNTHETIC_SECRET"'),
  node('button_continue'),
);

test('Samsung installation credential confirmation is recognized without exposing field contents', () => {
  const prompt = parseDeviceCredentialPrompt(xml, focus);
  assert.equal(prompt.kind, 'entry');
  assert.equal(prompt.userId, 0);
  assert.deepEqual(prompt.field, { x: 55, y: 50, focused: true });
  assert.ok(prompt.confirm);
  assert.ok(!JSON.stringify(prompt).includes('SYNTHETIC_SECRET'));
  assert.equal(parseDeviceCredentialPrompt(hierarchy(node('button_use_credential')), focus).kind, 'chooser');
});

test('only the actual focused system owner can request its saved device credential', () => {
  for (const [tree, window] of [
    [xml, 'mCurrentFocus=Window{abc123 u0 com.example.login/.Login}'],
    [xml.replaceAll(`package="${owner}"`, 'package="com.example.login"'), focus],
    [xml, focus.replace('ConfirmCredentialActivity', 'WorkProfileConfirmCredentialActivity')],
    [xml, 'no focused window'],
    [xml.replaceAll('[10,20][100,80]', '[0,0][0,0]'), focus],
    [hierarchy(node('lockPassword', 'password="true"'), node('title', 'text="请输入新的数字密码"')), focus],
  ])
    assert.equal(parseDeviceCredentialPrompt(tree, window), null);
});

test('stock Android confirmation is separate from choosing a new lock password', () => {
  const stock = xml.replaceAll(owner, 'com.android.settings').replaceAll('lockPassword', 'password_entry');
  assert.equal(
    parseDeviceCredentialPrompt(
      stock,
      'mCurrentFocus=Window{abc123 u0 com.android.settings/.password.ConfirmLockPassword}',
    ).kind,
    'entry',
  );
  assert.equal(
    parseDeviceCredentialPrompt(
      stock,
      'mCurrentFocus=Window{abc123 u0 com.android.settings/.password.ChooseLockPassword}',
    ),
    null,
  );
});

test('Samsung overlay titles are resolved through native package ownership, not their text', () => {
  const window = windows('mCurrentFocus=Window{abc123 u0 BiometricPrompt}', owner);
  assert.equal(nativePrompt(hierarchy(node('button_use_credential')), window, trustedUids).kind, 'chooser');
  assert.equal(nativePrompt(xml, windows(focus, owner, 12000), trustedUids), null);
  assert.equal(nativePrompt(xml, windows(focus, 'com.example.login', 1000), trustedUids), null);
  assert.equal(nativePrompt(xml, window, {}), null);
});

test('structured Android password semantics work independently of field names or language', () => {
  const result = nativePrompt(
    [
      {
        package: owner,
        identifier: owner + ':id/oem_renamed_field',
        type: 'android.widget.EditText',
        editable: true,
        password: true,
        focused: true,
        text: 'SYNTHETIC_SECRET',
        rect: { x: 10, y: 20, width: 90, height: 60 },
      },
    ],
    windows(focus),
    trustedUids,
  );
  assert.equal(result.kind, 'entry');
  assert.equal(result.field.focused, true);
  assert.ok(!JSON.stringify(result).includes('SYNTHETIC_SECRET'));
  for (const identifier of ['', 'android:id/password', 'different:id/entry']) {
    const prompt = nativePrompt(
      [
        {
          package: owner,
          identifier,
          type: 'android.widget.EditText',
          editable: true,
          password: true,
          focused: true,
          rect: { x: 10, y: 20, width: 90, height: 60 },
        },
      ],
      windows(focus),
      trustedUids,
    );
    assert.equal(prompt.kind, 'entry');
  }
  assert.equal(
    nativePrompt(
      [
        {
          package: owner,
          identifier: owner + ':id/lockPassword',
          type: 'android.widget.EditText',
          editable: true,
          password: false,
          focused: true,
          rect: { x: 10, y: 20, width: 90, height: 60 },
        },
      ],
      windows(focus),
      trustedUids,
    ),
    null,
  );
});

function nativeFixture() {
  const device = new DeviceManager({});
  let prompt = parseDeviceCredentialPrompt(xml, focus);
  let physicalOff = true;
  const scripts = [];
  device.credentialPrompt = async () => prompt;
  device.identity = async () => 'hardware';
  device.status = async () => ({ locked: false, screenOff: physicalOff });
  device.privateShell = async (_serial, script) => {
    scripts.push(script);
    if (scripts.length === 2) prompt = null;
  };
  return {
    device,
    scripts,
    setPrompt: (value) => {
      prompt = value;
    },
    screen: (value) => {
      physicalOff = value;
    },
  };
}

test('an already-unlocked phone can authenticate a system installation prompt privately', async () => {
  const f = nativeFixture();
  const result = await f.device.authenticateCredential('A', '739254', { identity: 'hardware' });
  assert.equal(result.status, 'prompt_closed');
  assert.equal(result.submitted, true);
  assert.equal(f.scripts.length, 2);
  assert.match(f.scripts[0], /mCurrentFocus=Window\{abc123 u0/);
  assert.match(f.scripts[0], /input text '739254'/);
  assert.match(f.scripts[1], /input tap/);
  assert.ok(!JSON.stringify(result).includes('739254'));
});

test('PIN auto-confirm never sends Enter into the next application', async () => {
  const f = nativeFixture();
  f.device.privateShell = async (_serial, script) => {
    f.scripts.push(script);
    f.setPrompt(null);
  };
  assert.equal((await f.device.authenticateCredential('A', '739254')).status, 'prompt_closed');
  assert.equal(f.scripts.length, 1);
  assert.ok(!f.scripts[0].includes('KEYCODE_ENTER'));
});

test('screen privacy, Android user, cancellation and changed windows prevent credential input', async () => {
  for (const scenario of ['screen', 'user', 'cancel', 'window']) {
    const f = nativeFixture();
    const options = {};
    if (scenario === 'screen') f.screen(false);
    if (scenario === 'user') options.userId = 10;
    if (scenario === 'cancel') options.canInput = () => false;
    if (scenario === 'window') {
      let reads = 0;
      f.device.credentialPrompt = async () =>
        ++reads === 1 ? parseDeviceCredentialPrompt(xml, focus) : null;
    }
    assert.equal((await f.device.authenticateCredential('A', '739254', options)).handled, false, scenario);
    assert.equal(f.scripts.length, 0, scenario);
  }
});

function savedFixture() {
  let entries = {};
  let opened = 0;
  let userId = 0;
  let outcome = 'unverified';
  const device = {
    identity: async () => 'hardware',
    credentialUser: async () => userId,
    authenticateCredential: async (_serial, _secret, options) => {
      if (!options.canAttempt('same-page')) return { handled: true, status: 'already_submitted' };
      options.onAttempt('same-page');
      return { handled: true, submitted: true, status: outcome };
    },
  };
  const unlocks = new PhoneUnlocks({
    device,
    vault: {
      seal: async () => 'encrypted',
      open: async () => {
        opened++;
        return '739254';
      },
    },
    read: () => entries,
    write: async (value) => {
      entries = value;
    },
  });
  return {
    device,
    unlocks,
    read: () => entries,
    opened: () => opened,
    user: (value) => {
      userId = value;
    },
    outcome: (value) => {
      outcome = value;
    },
  };
}

test('an uncertain submission is not replayed and only explicit rejection blocks the saved secret', async () => {
  const f = savedFixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  assert.equal((await f.unlocks.confirmCredential('A')).status, 'unverified');
  assert.equal((await f.unlocks.confirmCredential('A')).status, 'already_submitted');
  assert.equal(f.read().hardware.blocked, false);
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  f.outcome('rejected');
  await f.unlocks.confirmCredential('A');
  assert.equal(f.read().hardware.blocked, true);
});

test('a different Android user cannot decrypt the owner credential', async () => {
  const f = savedFixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  f.user(10);
  await assert.rejects(f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin' }));
  assert.equal((await f.unlocks.confirmCredential('A')).status, 'credential_user_changed');
  assert.equal(f.opened(), 0);
});
