import {
  fs,
  path,
  spawn,
  randomUUID,
  delay,
  tr,
  abortableWait,
  remoteAccessTool,
  existing,
} from './context.mjs';

export const controlMethods = {
  assertOrigin(task) {
    if (this.host.closing || !task.source || task.source === 'desktop' || !task.route)
      throw Error(tr('host.remoteAccessSent'));
    this.host.channels.assertActive(task);
    if (
      this.current &&
      (this.current.channel !== this.host.channels.forTask(task) ||
        this.current.origin !== JSON.stringify([task.channelId, task.origin]) ||
        (task.source === 'wechat' && this.current.account !== this.host.wechat.credentials))
    )
      throw Error(tr('host.wechatAccountChanged'));
  },

  openAndSend(task, serial, question = '', { isCurrent = () => true, interventionId, replace = false } = {}) {
    const operation = this.opening
      .catch(() => {})
      .then(async () => {
        const assertCurrent = () => {
          this.assertOrigin(task);
          if (this.host.state?.settings?.mirrorLinksEnabled === false)
            throw Error(tr('host.mirrorLinksDisabled'));
          if (this.host.activeTask !== task || this.host.taskAbort?.signal.aborted || !isCurrent())
            throw Error('Task is no longer active');
        };
        if (this.closing) await this.closing;
        assertCurrent();
        const channel = this.host.channels.forTask(task);
        await channel.openRoute?.(task.route);
        assertCurrent();
        this.host.requireConnectedPhone(serial);
        if (this.current?.invite.expiresAt <= Date.now()) await this.close();
        if (this.current && this.current.task !== task) await this.close();
        if (this.current && this.current.serial !== serial) throw Error(tr('host.phoneSharedEnd'));
        if (this.current && replace) await this.close();
        assertCurrent();
        const isNew = !this.current;
        try {
          if (isNew) {
            await this.start();
            assertCurrent();
            const name =
              this.host.state.settings.aliases?.[serial] ||
              this.host.devices.find((phone) => phone.serial === serial)?.model ||
              serial;
            const state = await this.api('/api/share', {
              serial,
              deviceName: name,
              minutes: 15,
              control: true,
              viewerUnlock: false,
            });
            assertCurrent();
            const invite = state.share;
            const url = new URL(invite?.url || 'invalid');
            const broker = new URL(this.broker);
            const sharePath = url.pathname.slice(broker.pathname.replace(/\/+$/, '').length);
            if (
              url.origin !== broker.origin ||
              !url.pathname.startsWith(broker.pathname.replace(/\/+$/, '') + '/s/') ||
              !/^\/s\/[A-Za-z0-9_-]{24}$/.test(sharePath) ||
              typeof invite.password !== 'string' ||
              invite.expiresAt <= Date.now()
            )
              throw Error('Invalid remote invitation');
            url.hash = new URLSearchParams({ key: invite.password }).toString();
            invite.url = url.href;
            this.current = {
              serial,
              invite,
              task,
              channel,
              origin: JSON.stringify([task.channelId, task.origin]),
              account: task.source === 'wechat' ? this.host.wechat.credentials : null,
              interventionId,
            };
            this.mode = 'view';
            this.timer = setInterval(() => void this.poll(), 250);
            this.timer.unref();
          }
          assertCurrent();
          if (question)
            await this.api('/api/control', {
              grant: false,
              message: 'share.control.assistantPausedTake',
            });
          assertCurrent();
          this.current.interventionId = interventionId;
          const { invite } = this.current;
          const text = [
            question,
            tr('host.remotePhoneAccess', { p0: invite.deviceName }),
            invite.url,
            tr('host.startsViewMode'),
            invite.oneTime ? tr('host.oneTimeMirrorLink') : '',
            tr('host.expiresMinutesKeep', {
              p0: Math.max(1, Math.ceil((invite.expiresAt - Date.now()) / 60000)),
            }),
          ]
            .filter(Boolean)
            .join('\n');
          await abortableWait(
            () => channel.sendText(task.route, text),
            AbortSignal.any([this.host.taskAbort.signal, AbortSignal.timeout(8000)]),
          );
          this.host.changed();
          return { sent: true, deviceName: invite.deviceName, expiresAt: invite.expiresAt, mode: 'view' };
        } catch (error) {
          if (isNew) await this.close().catch(() => {});
          throw error;
        }
      });
    this.opening = operation;
    return operation;
  },

  start() {
    if (this.starting) return this.starting;
    this.starting = this.startProcess().finally(() => {
      this.starting = null;
    });
    return this.starting;
  },

  async startProcess() {
    if (this.host.state?.settings?.mirrorLinksEnabled === false) throw Error(tr('host.mirrorLinksDisabled'));
    if (this.child) return;
    const cfg = await this.configuration();
    if (!cfg) throw Error(tr('host.mirrorLinksNotConfigured'));
    if (this.host.state?.settings?.mirrorLinksEnabled === false) throw Error(tr('host.mirrorLinksDisabled'));
    this.broker = cfg.broker;
    const { binary, server } = await this.components(cfg);
    if (!binary || !server) throw Error(tr('host.remoteAccessComponents'));
    if ((await this.checkBroker(cfg)) !== 'available') throw Error(tr('host.mirrorServiceUnavailable'));
    if (this.host.state?.settings?.mirrorLinksEnabled === false) throw Error(tr('host.mirrorLinksDisabled'));
    const runtimeDir = path.join(this.host.dataDir, 'remote-access', randomUUID());
    await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    this.runtimeDir = runtimeDir;
    const runtime = path.join(runtimeDir, 'runtime.json');
    const adb = this.host.device.adbPath();
    const args = [
      '--config-stdin',
      '--adb',
      adb === 'adb' ? cfg.adbPath || adb : adb,
      '--scrcpy-server',
      server,
      '--listen',
      '127.0.0.1:0',
      '--runtime',
      runtime,
      '--managed-control',
      '--exit-on-stdin-close',
    ];
    const child = this.launch(binary, args, {
      cwd: runtimeDir,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    this.child = child;
    child.stdin.on('error', () => {});
    child.stdin.write(JSON.stringify(cfg) + '\n');
    let exited = false;
    this.exited = new Promise((resolve) => {
      child.once('error', () => {
        exited = true;
        resolve();
      });
      child.once('exit', () => {
        exited = true;
        resolve();
      });
    });
    const deadline = Date.now() + 7000;
    while (!exited && Date.now() < deadline) {
      const receipt = await fs.readFile(runtime, 'utf8').then(
        (text) => {
          try {
            return JSON.parse(text);
          } catch {
            return null;
          }
        },
        () => null,
      );
      if (
        receipt?.pid === child.pid &&
        receipt.protocolVersion === 2 &&
        /^127\.0\.0\.1:\d+$/.test(receipt.listen) &&
        receipt.adminToken
      ) {
        this.address = 'http://' + receipt.listen;
        this.token = receipt.adminToken;
        return;
      }
      await delay(75);
    }
    throw Error(tr('host.remoteAccessStart'));
  },

  async api(endpoint, body) {
    if (!this.address || !this.child) throw Error('Remote service is unavailable');
    const response = await this.fetchImpl(this.address + endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Kaka-Admin': this.token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(endpoint === '/api/share' ? 45000 : 7000),
    });
    if (response.status === 410) throw Object.assign(Error('Remote session ended'), { ended: true });
    if (response.status === 426) throw Error(tr('share.error.updateHost'));
    const value = await response.json();
    if (!response.ok) {
      if (endpoint === '/api/share') throw Error(tr('host.mirrorLinkFailed'));
      throw Error('Remote request failed');
    }
    return value;
  },

  async poll() {
    if (this.polling || !this.current || this.closing) return;
    const current = this.current;
    this.polling = true;
    try {
      this.assertOrigin(this.current.task);
      if (this.current.invite.expiresAt <= Date.now()) {
        await this.close();
        await this.host.interventionLinkUnavailable?.(current.task, current.interventionId, 'expired');
        return;
      }
      const state = await this.api('/api/control');
      if (this.current !== current) return;
      this.mode = state.mode === 'control' ? 'control' : 'view';
      if (state.request) await this.handleRequest(state.request);
      this.host.changed();
    } catch {
      // Keep the Agent paused after connection loss; never interpret it as completion.
      if (this.current === current) {
        await this.close().catch(() => {});
        await this.host
          .interventionLinkUnavailable?.(current.task, current.interventionId, 'unavailable')
          .catch(() => {});
      }
    } finally {
      this.polling = false;
    }
  },

  async handleRequest(request) {
    const current = this.current;
    if (!current) return;
    try {
      this.assertOrigin(current.task);
      if (request.kind === 'takeover') {
        this.claiming = true;
        const task = this.host.activeTask || null;
        await this.host.takeover(current.serial, { remote: true });
        this.assertOrigin(current.task);
        if (
          this.current !== current ||
          (this.host.activeTask || null) !== task ||
          (task && ['completed', 'failed', 'canceled', 'interrupted', 'stopping'].includes(task.status))
        )
          throw Error('Task changed during takeover');
        this.controlled = { task, pending: this.host.pendingAnswer };
        await this.api('/api/control', { id: request.id, grant: true });
        this.mode = 'control';
      } else if (request.kind === 'continue') {
        const controlled = this.controlled;
        await this.releaseControl();
        if (
          !controlled ||
          (this.host.activeTask || null) !== controlled.task ||
          this.host.pendingAnswer !== controlled.pending
        )
          throw Error('The original handoff is no longer active');
        await this.host.continueTask(controlled.task?.id);
      }
    } catch {
      await this.api('/api/control', {
        grant: false,
        message: 'share.control.handoffIncomplete',
      }).catch(() => {});
      this.mode = 'view';
    } finally {
      this.claiming = false;
    }
    this.host.changed();
  },

  async releaseControl() {
    if (!this.current) return;
    try {
      await this.api('/api/control', { grant: false });
    } catch {
      await this.close();
    }
    this.mode = 'view';
    this.controlled = null;
  },

  async close() {
    if (this.closing) return this.closing;
    this.closing = this.stop();
    try {
      await this.closing;
    } finally {
      this.closing = null;
    }
  },

  async stop() {
    await this.starting?.catch(() => {});
    clearInterval(this.timer);
    const child = this.child;
    this.stoppingInput = Boolean(child);
    this.current = null;
    this.controlled = null;
    this.mode = 'view';
    if (child) {
      // EOF also closes the service after an unexpected Host process exit.
      child.stdin?.end();
      const finished = await Promise.race([
        this.exited.then(() => true),
        delay(8000, undefined, { ref: false }).then(() => false),
      ]);
      if (!finished) {
        child.kill();
        await this.exited;
      }
    }
    this.child = null;
    this.stoppingInput = false;
    this.address = this.token = null;
    if (this.runtimeDir) {
      await fs.unlink(path.join(this.runtimeDir, 'runtime.json')).catch(() => {});
      await fs.rmdir(this.runtimeDir).catch(() => {});
      this.runtimeDir = null;
    }
    this.host.changed();
  },
};
