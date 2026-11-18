// Opt-in Electron main-process test. Uses the owner's existing encrypted vault
// locally on S25 and a native Android credential-confirmation activity. No PIN
// is passed in argv, written into evidence, or sent to a model/channel.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const serial = 'SERIAL';
const base = process.cwd();
const root = path.join(base, 'dist');
const out = path.resolve(
  process.env.KAKA_TEST_OUT || 'artifacts/qa/credential-and-h5-20261110/credential-device',
);
// Chromium's Windows encryption key belongs to the existing Electron profile.
// This process creates no window and does not initialize a second AppHost.
app.setPath('userData', path.join(process.env.APPDATA, 'kakabaka'));
const profileFile = path.join(process.env.APPDATA, 'kakabaka/host/state.json');
const profile = () => JSON.parse(fs.readFileSync(profileFile, 'utf8'));
const idle = () =>
  !profile().tasks.some((task) => !['completed', 'failed', 'canceled', 'interrupted'].includes(task.status));
const record = {
  passed: false,
  serial,
  nativeVault: true,
  physicalPhone: true,
  sendsToModel: false,
  phases: [],
};
let device, baseline;
const deadline = new AbortController();
const timer = setTimeout(() => deadline.abort(), 90000);
app
  .whenReady()
  .then(async () => {
    await fsp.mkdir(out, { recursive: true });
    const manifest = JSON.parse(await fsp.readFile(path.join(root, 'build-manifest.json'), 'utf8'));
    record.sourceSnapshotId = manifest.sourceSnapshotId;
    record.harnessSha256 = createHash('sha256')
      .update(await fsp.readFile(__filename))
      .digest('hex');
    for (const source of manifest.sources)
      assert.equal(
        createHash('sha256')
          .update(await fsp.readFile(source.file))
          .digest('hex'),
        source.sha256,
      );
    try {
      assert.ok(idle(), 'The normal app must have no active or queued task');
      const { DeviceManager } = await import(pathToFileURL(path.join(root, 'packages/host/src/device.mjs')));
      const { PhoneUnlocks } = await import(pathToFileURL(path.join(root, 'packages/host/src/unlock.mjs')));
      device = new DeviceManager({
        root,
        dataDir: path.join(out, 'native-runtime'),
        config: () => ({
          adbPath: 'C:/Android/Sdk/platform-tools/adb.exe',
          scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
        }),
        log: () => {},
      });
      const nativeUnlock = device.unlock.bind(device);
      device.unlock = (phoneSerial, password, options) => {
        record.nativeUnlockStarted = true;
        return nativeUnlock(phoneSerial, password, {
          ...options,
          canInput: () => idle() && options.canInput(),
        });
      };
      const identity = await device.identity(serial, deadline.signal);
      let entries = structuredClone(profile().deviceUnlocks);
      assert.ok(
        entries[identity]?.encryptedPassword && !entries[identity].blocked,
        'A valid saved credential is required',
      );
      assert.ok(safeStorage.isEncryptionAvailable());
      const unlocks = new PhoneUnlocks({
        device,
        vault: {
          open: async (encrypted) => {
            try {
              const value = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
              record.vaultOpened = true;
              return value;
            } catch (error) {
              record.vaultError = error.message;
              throw error;
            }
          },
        },
        read: () => entries,
        write: async (value) => {
          entries = value;
        },
      });
      baseline = await device.status(serial, { lightweight: true, signal: deadline.signal });
      record.phases.push({ name: 'before', ...baseline });
      assert.equal(baseline.screenOff, true);
      await device.startControl(serial);
      assert.ok(idle());
      const controlled = await device.status(serial, { lightweight: true, signal: deadline.signal });
      if (controlled.locked)
        await device.shell(['wm', 'dismiss-keyguard'], { serial, signal: deadline.signal });
      const unlocked = await unlocks.prepare(serial, controlled, deadline.signal, undefined, identity);
      record.phases.push({ name: 'after-keyguard-unlock', ...unlocked });
      assert.equal(unlocked.locked, false);
      assert.equal(unlocked.screenOff, true);
      assert.ok(idle());
      if (!process.argv.includes('--with-model')) {
        record.activityStart = await device.shell(
          ['am', 'start', '-a', 'android.app.action.CONFIRM_DEVICE_CREDENTIAL'],
          {
            serial,
            signal: deadline.signal,
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
        const prompt = await device.credentialPrompt(serial, deadline.signal);
        if (!prompt) {
          const { XMLParser } = await import('fast-xml-parser');
          const dump = await device.adb(['shell', '-tt', 'uiautomator', 'dump', '/dev/tty'], {
            serial,
            signal: deadline.signal,
            timeout: 7000,
          });
          const tree = dump.match(/<hierarchy\b[^>]*>[\s\S]*?<\/hierarchy>/)?.[0];
          const nodes = tree
            ? [
                new XMLParser({
                  ignoreAttributes: false,
                  attributeNamePrefix: '',
                  processEntities: false,
                }).parse(tree).hierarchy?.node,
              ]
            : [];
          record.nativeFields = [];
          while (nodes.length) {
            const node = nodes.pop();
            if (Array.isArray(node)) nodes.push(...node);
            else if (node && typeof node === 'object') {
              if (node['resource-id'] || node.password === 'true')
                record.nativeFields.push({
                  package: node.package,
                  id: node['resource-id'],
                  type: node.class,
                  password: node.password,
                  focused: node.focused,
                });
              nodes.push(node.node);
            }
          }
          record.focus = (
            await device.shell(['dumpsys', 'window', 'windows'], { serial, signal: deadline.signal })
          )
            .split('\n')
            .filter((line) => /mCurrentFocus=|mFocusedApp=/.test(line))
            .map((line) => line.trim());
        }
        record.prompt = prompt && {
          owner: prompt.owner,
          component: prompt.component,
          kind: prompt.kind,
          userId: prompt.userId,
        };
        assert.ok(prompt, 'A native credential prompt must be recognized');
        record.authentication = await unlocks.confirmCredential(serial, {
          expectedIdentity: identity,
          signal: deadline.signal,
          canInput: idle,
        });
        assert.equal(record.authentication.submitted, true);
        assert.equal(record.authentication.status, 'prompt_closed');
        const verified = await device.status(serial, { lightweight: true, signal: deadline.signal });
        assert.equal(verified.locked, false);
        assert.equal(verified.screenOff, true);
        assert.equal(await device.credentialPrompt(serial, deadline.signal), null);
        record.phases.push({ name: 'after-system-credential-confirmation', ...verified });
      }
      if (process.argv.includes('--with-model')) {
        assert.ok(idle());
        await device.stopControl(serial);
        const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
        const selected = profile().models.find((row) => row.id === profile().selectedModel);
        assert.ok(
          selected &&
            !selected.encryptedKey &&
            !(selected.headers || []).some((row) => row.enabled !== false && row.encryptedValue),
        );
        const model = { ...selected, vision: false, maxTokens: Math.min(selected.maxTokens || 8192, 8192) };
        const modelData = path.join(base, '.kaka', 'credential-model-' + Date.now());
        await fsp.mkdir(modelData, { recursive: true });
        await fsp.writeFile(
          path.join(modelData, 'state.json'),
          JSON.stringify({
            onboardingDone: true,
            models: [model],
            selectedModel: model.id,
            settings: {
              phoneObservationMode: 'accessibility',
              language: 'zh-CN',
              autoStart: false,
              notifications: false,
              adbPath: 'C:/Android/Sdk/platform-tools/adb.exe',
              scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
              aliases: { [serial]: 'Galaxy S25' },
            },
          }),
        );
        const host = new AppHost({
          root,
          dataDir: modelData,
          vault: {
            seal: async (value) => safeStorage.encryptString(value).toString('base64'),
            open: async (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
          },
        });
        const refresh = host.refreshDevices.bind(host);
        host.refreshDevices = async () => {
          await refresh();
          host.devices = host.devices.filter((row) => row.serial === serial);
          return host.devices;
        };
        host.unlocks.read = () => entries;
        host.unlocks.write = async (value) => {
          entries = value;
        };
        host.scheduleRuntimePrewarm = () => {};
        const ready = host.phoneReady.bind(host);
        host.phoneReady = async (...args) => {
          assert.ok(idle());
          return ready(...args);
        };
        const confirm = host.unlocks.confirmCredential.bind(host.unlocks);
        const structuredReader = host.device.credentialReader;
        host.device.credentialReader = async (...args) => {
          const result = await structuredReader(...args);
          if (result) {
            record.structuredReads = (record.structuredReads || 0) + 1;
            record.lastStructuredFields = result
              .filter((node) => node.package === 'com.samsung.android.biometrics.app.setting')
              .map(({ identifier, type, password, editable, focused }) => ({
                identifier,
                type,
                password,
                editable,
                focused,
              }));
          }
          return result;
        };
        host.unlocks.confirmCredential = async (...args) => {
          assert.ok(idle());
          const result = await confirm(...args);
          record.modelAuthentication = result;
          return result;
        };
        try {
          await host.initialize();
          await host.startServices();
          // Normal installation has already connected the phone reader before
          // authentication. Its cold start can dismiss an existing challenge.
          await host.mobile.call(
            'mobile_list_elements_on_screen',
            { device: serial },
            { signal: deadline.signal },
          );
          await host.device.startControl(serial);
          const modelPhone = await host.unlocks.prepare(
            serial,
            await host.device.status(serial, { lightweight: true }),
            deadline.signal,
            undefined,
            identity,
          );
          assert.equal(modelPhone.locked, false, 'Prepare keyguard before opening the system challenge');
          assert.equal(modelPhone.screenOff, true);
          await host.device.shell(['am', 'start', '-a', 'android.app.action.CONFIRM_DEVICE_CREDENTIAL'], {
            serial,
          });
          await new Promise((resolve) => setTimeout(resolve, 500));
          const challenge = await host.device.credentialPrompt(serial);
          if (!challenge)
            record.modelFocus = (await host.device.shell(['dumpsys', 'window'], { serial }))
              .split('\n')
              .filter((line) => /mCurrentFocus=|mFocusedApp=/.test(line))
              .map((line) => line.trim());
          assert.ok(challenge, 'The challenge must stay open after reader setup');
          const accepted = await host.enqueue({
            prompt:
              '请检查 Galaxy S25 当前系统身份验证页，用本机已保存的设备密码完成验证。只处理这次系统确认，不安装、卸载或登录其他应用。成功后核对弹窗消失并简短报告结果，不要把密码发到对话中。',
            skillSelection: { mode: 'none' },
          });
          const task = host.state.tasks.find((row) => row.id === accepted.id);
          while (!['completed', 'failed', 'canceled', 'interrupted'].includes(task.status)) {
            deadline.signal.throwIfAborted();
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          record.modelTask = {
            model: model.model,
            status: task.status,
            result: task.result,
            steps: task.steps.map(({ name, time, status }) => ({ name, time, status })),
          };
          assert.equal(task.status, 'completed', task.error || task.result);
          assert.equal(
            task.intervention,
            undefined,
            'A saved native credential must not be handed back to a human',
          );
          assert.equal(record.modelAuthentication?.submitted, true);
          assert.equal(record.modelAuthentication?.status, 'prompt_closed');
          assert.ok(record.structuredReads > 0, 'The Android structured reader must be exercised');
          assert.equal(await host.device.credentialPrompt(serial), null);
          record.realModel = true;
        } finally {
          if (host.activeTask) await host.stopTask(host.activeTask.id).catch(() => {});
          await host.close();
        }
      }
      record.passed = true;
    } catch (error) {
      record.error = error.message;
    } finally {
      if (device) {
        if (!record.passed && idle()) {
          for (let attempt = 0; attempt < 2; attempt++) {
            const prompt = await device.credentialPrompt(serial).catch(() => null);
            if (!prompt) break;
            await device.shell(['input', 'keyevent', 'KEYCODE_BACK'], { serial }).catch(() => {});
          }
        }
        await device.stopControl(serial).catch(() => {});
        const status = await device.status(serial, { lightweight: true }).catch(() => ({}));
        record.phases.push({ name: 'after-cleanup', ...status });
        if (status.screenOff !== true) {
          record.passed = false;
          record.cleanupError = 'Physical screen-off was not confirmed';
        }
      }
      clearTimeout(timer);
      record.finishedAt = new Date().toISOString();
      await fsp.writeFile(path.join(out, 'receipt.json'), JSON.stringify(record, null, 2));
      console.log(
        JSON.stringify({
          passed: record.passed,
          prompt: record.prompt,
          authentication: record.authentication,
          error: record.error,
          out,
        }),
      );
      app.exit(record.passed ? 0 : 1);
    }
  })
  .catch((error) => {
    console.error(error.message);
    app.exit(1);
  });
