const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  ipcMain,
  dialog,
  shell,
  clipboard,
  safeStorage,
  powerSaveBlocker,
  Notification,
  net,
  protocol,
} = require('electron');
const { fork, execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { ZipFile } = require('yazl');
const { id: appId, releasePage } = require('./app-identity.cjs');
const { createAppUpdates, hasUpdateConfiguration } = require('./app-updates.cjs');
const releaseInfo = require('./release-info.cjs');
const root = path.resolve(__dirname, '../../..');
const { readDistribution } = require(path.join(root, 'packages/shared/src/distribution.mjs'));
const { officialUrl } = require(path.join(root, 'packages/shared/src/site.mjs'));
const distribution = readDistribution(root);
const { createLaunchLog } = require(path.join(root, 'packages/host/src/launch-log.mjs'));
let launchLog;
const { hostRuntimeEnvironment, desktopNodePath } = require(
  path.join(root, 'packages/host/src/runtime-environment.mjs'),
);
const { sourceSnapshotId } = require(path.join(root, 'build-manifest.json'));
const { terminalStatuses: terminal } = require(path.join(root, 'packages/shared/src/task-status.mjs'));
const buildId = sourceSnapshotId.slice(0, 12);
const mac = process.platform === 'darwin';
const windows = process.platform === 'win32';
const windowsTitleBarHeight = 46;
const windowsAppId =
  distribution.edition === 'microsoft-store'
    ? `${distribution.packageFamilyName}!OPENBAKA`
    : app.isPackaged
      ? appId
      : `${appId}.dev`;
app.setName('OPENBAKA');
const dataDir = process.env.KAKA_DATA_DIR || path.join(app.getPath('userData'), 'host');
if (process.env.KAKA_DATA_DIR) app.setPath('userData', path.resolve(process.env.KAKA_DATA_DIR, 'electron'));
let tr = (message) => message,
  setLocale = () => {};
let win,
  windowPainted = false,
  tray,
  host,
  hostReady = false,
  replacingHost = false,
  startupError,
  loginStatus,
  state,
  quitting = false,
  checkingQuit = false,
  blocker;
let openWindowMenu;
let notifiedQuestion = '';
let jumpListLanguage;
const shellActions = new Set(['open', 'new', 'history']);
let pendingShellAction = process.argv.find((arg) => arg.startsWith('--kaka-action='))?.split('=')[1];
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#212121' : '#ffffff');
function syncMacAppearance(theme) {
  if (!mac) return;
  const source = theme === 'light' || theme === 'dark' ? theme : 'system';
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
}
function updateWindowTheme(theme) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  win.setTitleBarOverlay({
    color: theme === 'dark' ? '#2f2f2f' : '#f3f3f3',
    symbolColor: theme === 'dark' ? '#eeeeee' : '#222222',
    height: windowsTitleBarHeight,
  });
}
const requests = new Map();
const active = () => hostReady && state?.tasks?.find((t) => !terminal.has(t.status) && t.status !== 'queued');
const icon = () => path.join(root, 'apps/desktop/resources/icon.png');
const appUpdates = createAppUpdates({
  platform: process.platform,
  version: app.getVersion(),
  edition: distribution.edition,
  enabled:
    app.isPackaged &&
    distribution.edition === 'direct' &&
    !process.windowsStore &&
    ((mac && process.arch === 'arm64') || (windows && process.arch === 'x64')) &&
    hasUpdateConfiguration(process.platform, process.resourcesPath),
  fetch: (url, options) => net.fetch(url, options),
  onChange: (update) => {
    if (win && !win.isDestroyed()) win.webContents.send('app-update', update);
    if (update.status === 'ready' && Notification.isSupported()) {
      const notice = new Notification({
        title: tr('desktop.appUpdates'),
        body: tr('desktop.appUpdateReady', { p0: update.version }),
        icon: icon(),
      });
      notice.on('click', () => action('settings', { section: 'about' }));
      notice.show();
    }
  },
  onInstallFailure: resumeAfterUpdateFailure,
});
function showMainWindow() {
  if (!windowPainted || !win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function action(name, args = {}) {
  showMainWindow();
  win?.webContents.send('action', { name, args });
}
function dispatchShellAction(name) {
  showMainWindow();
  if (!shellActions.has(name) || name === 'open') return;
  if (hostReady) action(name);
  else pendingShellAction = name;
}
function loginItem() {
  // Store startup tasks require a separate WinRT implementation. Do not write
  // the unpackaged Run registry entry from this edition.
  if (distribution.edition === 'microsoft-store') return { supported: false, enabled: false };
  if (!app.isPackaged || (!windows && !mac)) return { supported: false, enabled: false };
  try {
    const item = app.getLoginItemSettings();
    return {
      supported: true,
      enabled: windows ? item.executableWillLaunchAtLogin : item.status === 'enabled',
      requiresApproval:
        item.status === 'requires-approval' ||
        (windows && item.openAtLogin && !item.executableWillLaunchAtLogin),
    };
  } catch {
    return { supported: false, enabled: false };
  }
}
function publishState() {
  if (!state || win?.isDestroyed()) return;
  win?.webContents.send('state', { ...state, loginItem: (loginStatus ??= loginItem()) });
}
function rpc(method, args = {}, timeout = method === 'close' ? 20000 : 240000) {
  return new Promise((resolve, reject) => {
    if (!host?.connected || (!hostReady && method !== 'close'))
      return reject(new Error(tr('desktop.serviceDisconnectedRestore')));
    const id = randomUUID();
    const timer = setTimeout(() => {
      requests.delete(id);
      reject(new Error(tr('desktop.operationTimedCheck')));
    }, timeout);
    requests.set(id, { resolve, reject, timer });
    host.send({ type: 'command', id, method, args }, (error) => {
      if (!error || !requests.delete(id)) return;
      clearTimeout(timer);
      reject(error);
    });
  });
}
function updatePower() {
  const needed =
    hostReady &&
    (!!(active() && state.settings.keepAwake) ||
      !!(state?.wechat.enabled && state.settings.wechatKeepAwake) ||
      !!(
        state?.channels?.some((channel) => channel.id !== 'wechat-clawbot' && channel.enabled) &&
        state.settings.channelKeepAwake
      ));
  if (needed && !blocker) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!needed && blocker) {
    powerSaveBlocker.stop(blocker);
    blocker = null;
  }
}
function menus() {
  const task = active();
  const template = [
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [
              { label: tr('desktop.aboutKakabaka'), click: () => action('settings', { section: 'about' }) },
              { label: tr('desktop.settings2'), accelerator: 'Cmd+,', click: () => action('settings') },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { label: tr('desktop.quitKakabaka'), accelerator: 'Cmd+Q', click: requestQuit },
            ],
          },
        ]
      : []),
    {
      id: 'file',
      label: tr('desktop.file'),
      submenu: [
        { label: tr('common.newConversation'), accelerator: 'CmdOrCtrl+N', click: () => action('new') },
        { label: tr('desktop.openConversationHistory'), click: () => action('history') },
        {
          label: tr('desktop.exportExchange2'),
          enabled: !!state?.tasks?.length,
          click: () => action('export'),
        },
        ...(mac
          ? []
          : [
              { label: tr('desktop.settings2'), accelerator: 'CmdOrCtrl+,', click: () => action('settings') },
            ]),
        { type: 'separator' },
        { label: tr('desktop.closeWindow'), accelerator: 'CmdOrCtrl+W', click: () => win?.close() },
        ...(process.platform === 'win32'
          ? [{ label: tr('desktop.quit'), accelerator: 'Ctrl+Q', click: requestQuit }]
          : []),
      ],
    },
    {
      id: 'edit',
      label: tr('common.edit'),
      submenu: [
        { role: 'undo', label: tr('desktop.undo') },
        { role: 'redo', label: tr('desktop.redo') },
        { type: 'separator' },
        { role: 'cut', label: tr('desktop.cut') },
        { role: 'copy', label: tr('desktop.copy') },
        { role: 'paste', label: tr('desktop.paste') },
        { role: 'selectAll', label: tr('desktop.selectAll') },
        { type: 'separator' },
        {
          label: tr('desktop.searchConversations'),
          accelerator: 'CmdOrCtrl+F',
          click: () => action('search'),
        },
      ],
    },
    {
      id: 'view',
      label: tr('desktop.view'),
      submenu: [
        { label: tr('common.showHideSidebar'), click: () => action('sidebar') },
        { label: tr('desktop.showHidePhone'), click: () => action('phone') },
      ],
    },
    ...(mac ? [{ role: 'windowMenu', label: tr('desktop.window') }] : []),
    {
      id: 'help',
      label: tr('common.help'),
      submenu: [
        { label: tr('desktop.help'), click: () => action('help') },
        {
          label: tr('common.troubleshootingDetails'),
          click: () => action('settings', { section: 'diagnostics' }),
        },
        { label: tr('desktop.about'), click: () => action('settings', { section: 'about' }) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (process.platform === 'win32') win?.setMenuBarVisibility(false);
  const openWindow = { label: tr('desktop.openMainWindow'), click: showMainWindow };
  const newTask = { label: tr('common.newConversation'), click: () => action('new') };
  const history = { label: tr('desktop.conversationHistory'), click: () => action('history') };
  if (mac) app.dock.setMenu(Menu.buildFromTemplate([openWindow, newTask, history]));
  if (windows && app.isPackaged && !process.env.KAKA_DATA_DIR && jumpListLanguage !== newTask.label) {
    const actions = [
      ['open', openWindow.label],
      ['new', newTask.label],
      ['history', history.label],
    ];
    if (
      app.setUserTasks(
        actions.map(([name, title]) => ({
          program: process.execPath,
          arguments: `--kaka-action=${name}`,
          title,
          description: title,
          iconPath: process.execPath,
          iconIndex: 0,
        })),
      )
    )
      jumpListLanguage = newTask.label;
  }
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      openWindow,
      ...(task
        ? [
            {
              label: tr('desktop.conversation', { p0: task.title.slice(0, 24) }),
              click: () => action('current'),
            },
          ]
        : []),
      newTask,
      history,
      {
        label: task
          ? tr('desktop.stopCurrentOperation2', {
              p0:
                task.source === 'wechat'
                  ? tr('common.wechat')
                  : (state?.channels || []).find((channel) => channel.id === task.channelId)?.name ||
                    tr('desktop.desktop2'),
            })
          : tr('desktop.stopCurrentOperation'),
        enabled: !!task && task.status !== 'stopping',
        click: () => rpc('task.stop', { id: task.id }).catch(showError),
      },
      { label: tr('common.channels'), click: () => action('channels') },
      { type: 'separator' },
      { label: tr('desktop.quitApp2'), click: requestQuit },
    ]),
  );
  tray?.setToolTip('OPENBAKA');
}
function notifyTaskQuestion() {
  const task = active();
  if (!task?.question || !['waiting_human', 'waiting_input', 'waiting_confirmation'].includes(task.status)) {
    notifiedQuestion = '';
    return;
  }
  const key = [task.id, task.status, task.question].join(':');
  if (!state.settings.notifications || win?.isFocused() || key === notifiedQuestion) return;
  notifiedQuestion = key;
  const notice = new Notification({
    title: tr('common.inputNeeded'),
    body: tr('desktop.openKakabakaView'),
    icon: icon(),
  });
  notice.on('click', () => action('current'));
  notice.show();
}
function notifyScheduleAttention({ id, status }) {
  if (!state?.settings.notifications || !Notification.isSupported()) return;
  const body = {
    needs_attention: tr('desktop.openRunHistory'),
    missed: tr('desktop.runMissedOpen'),
    unconfirmed: tr('desktop.checkVerifiedOpen'),
    failed: tr('desktop.checkFinishOpen'),
  }[status];
  if (!body) return;
  const notice = new Notification({ title: tr('desktop.automations'), body, icon: icon() });
  notice.on('click', () => action('scheduleAttention', { id }));
  notice.show();
}
function showError(error) {
  win?.webContents.send('action', { name: 'error', args: { message: error.message } });
}
function lockInterfaceScale(contents) {
  const reset = () => contents.setZoomFactor(1);
  reset();
  contents.on('dom-ready', reset);
  contents.on('did-finish-load', () => {
    reset();
    contents.setVisualZoomLevelLimits(1, 1).catch(showError);
  });
  contents.on('before-input-event', (event, input) => {
    if ((input.control || input.meta) && ['0', '=', '+', '-', '_', 'Add', 'Subtract'].includes(input.key))
      event.preventDefault();
  });
  contents.on('before-mouse-event', (event, input) => {
    if (input.type === 'mouseWheel' && input.modifiers?.some((key) => ['control', 'meta'].includes(key)))
      event.preventDefault();
  });
  contents.on('zoom-changed', (event) => {
    event.preventDefault();
    reset();
  });
}
async function requestQuit() {
  if (quitting || replacingHost || checkingQuit) return;
  checkingQuit = true;
  try {
    const live = await rpc('state', {}, 2000).catch(() => state);
    const waiting = live?.tasks?.filter((task) => !terminal.has(task.status)) || [];
    if (waiting.length) {
      const result = await dialog.showMessageBox(win, {
        type: 'question',
        title: tr('desktop.quitApp'),
        message: tr('desktop.messagesStillProgress', { p0: waiting.length }),
        detail: tr('desktop.quittingStopsPhone'),
        buttons: [tr('common.cancel'), tr('desktop.stopQuit')],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response !== 1) return;
    }
    quitting = true;
    await closeHost();
    updatePower();
    tray?.destroy();
    app.quit();
  } finally {
    checkingQuit = false;
  }
}
async function closeHost({ onlyWhenIdle = false } = {}) {
  const child = host;
  if (!child) return !onlyWhenIdle;
  try {
    if ((await rpc('close', { onlyWhenIdle })) === false) return false;
  } catch (error) {
    if (onlyWhenIdle) throw error;
    child.kill();
  }
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit').catch(() => {});
  return true;
}
function resumeAfterUpdateFailure() {
  quitting = false;
  if (!host) startHost();
}
async function installUpdate() {
  if (appUpdates.state.status !== 'ready') return 'unavailable';
  if (!hostReady || quitting || replacingHost || checkingQuit) return 'busy';
  checkingQuit = true;
  quitting = true;
  try {
    if (!(await closeHost({ onlyWhenIdle: true }))) return 'busy';
    return appUpdates.install() ? 'installing' : 'failed';
  } catch (error) {
    console.error('Could not close the host for an update:', error.message);
    return 'failed';
  } finally {
    checkingQuit = false;
    if (appUpdates.state.status !== 'installing') resumeAfterUpdateFailure();
  }
}
function startHost() {
  if (host || quitting) return;
  startupError = null;
  if (state?.hostDisconnected) {
    state = { ...state, service: { ...state.service, status: 'starting', error: null } };
    publishState();
  }
  const node = desktopNodePath({ packaged: app.isPackaged });
  const child = fork(path.join(root, 'packages/host/src/child.mjs'), [], {
    execPath: node,
    windowsHide: true,
    cwd: root,
    env: {
      ...hostRuntimeEnvironment(),
      ELECTRON_RUN_AS_NODE: node === process.execPath ? '1' : '',
      KAKA_ROOT: root,
      KAKA_SYSTEM_LOCALE: app.getLocale(),
      KAKA_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  host = child;
  const hostLog = createLaunchLog(dataDir);
  launchLog = hostLog;
  hostLog.on('error', showError);
  child.stdout.pipe(hostLog, { end: false });
  child.stderr.pipe(hostLog, { end: false });
  child.on('message', (message) => {
    if (host !== child) return;
    if (message.type === 'phoneFrame') {
      const { id, frame } = message;
      if (win && !win.isDestroyed()) {
        const packets = frame.packets.map(({ bytes, ...packet }) => ({
          ...packet,
          bytes: Uint8Array.from(Buffer.from(bytes, 'base64')),
        }));
        win.webContents.send('phone-frame', { id, frame: { ...frame, packets } });
      } else if (child.connected) child.send({ type: 'phoneFrameResult', id }, () => {});
      return;
    }
    if (message.type === 'mirror') {
      if (win && !win.isDestroyed() && win.isVisible()) {
        const frame = message.frame;
        if (frame.type === 'packet') frame.bytes = Uint8Array.from(Buffer.from(frame.bytes, 'base64'));
        win.webContents.send('mirror', frame);
      }
      return;
    }
    if (message.type === 'scheduleAttention') {
      notifyScheduleAttention(message.notice);
      return;
    }
    if (message.type === 'vault') {
      let reply;
      try {
        if (
          !safeStorage.isEncryptionAvailable() ||
          (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
        )
          throw new Error(tr('desktop.systemCredentialProtection'));
        const value =
          message.operation === 'seal'
            ? safeStorage.encryptString(message.value).toString('base64')
            : safeStorage.decryptString(Buffer.from(message.value, 'base64'));
        reply = { value };
      } catch (error) {
        reply = { error: error.message };
      }
      if (child.connected) child.send({ type: 'vaultResult', id: message.id, ...reply }, () => {});
    }
    if (message.type === 'ready' || (hostReady && message.type === 'state')) {
      hostReady = true;
      state = { ...message.state, appVersion: app.getVersion(), buildId };
      setLocale(state.settings.language, app.getLocale());
      syncMacAppearance(state.settings.theme);
      publishState();
      menus();
      updatePower();
      notifyTaskQuestion();
      if (pendingShellAction) {
        const name = pendingShellAction;
        pendingShellAction = null;
        dispatchShellAction(name);
      }
    }
    if (message.type === 'result') {
      const request = requests.get(message.id);
      if (!request) return;
      clearTimeout(request.timer);
      requests.delete(message.id);
      message.error ? request.reject(new Error(message.error)) : request.resolve(message.value);
    }
    if (message.type === 'fatal') showError(new Error(message.error));
  });
  const exited = () => {
    if (host !== child) return;
    host = null;
    hostReady = false;
    hostLog.end();
    for (const r of requests.values()) {
      clearTimeout(r.timer);
      r.reject(new Error(tr('desktop.runtimeExited')));
    }
    requests.clear();
    updatePower();
    if (!quitting && !replacingHost) {
      const error = tr('desktop.serviceStoppedUnexpectedly');
      if (state) {
        state = { ...state, hostDisconnected: true, service: { status: 'failed', error } };
        publishState();
        menus();
      } else {
        startupError = error;
        win?.webContents.send('action', { name: 'startupError', args: { message: error } });
      }
    }
  };
  child.once('error', exited);
  child.once('exit', exited);
}
function requireSender(event) {
  if (event.sender !== win?.webContents) throw new Error(tr('desktop.invalidWindowRequest'));
}
async function saveZip(event, kind, args) {
  const task = state.tasks.find((t) => t.id === args.id);
  if (kind === 'task' && !task) throw new Error(tr('desktop.openConversationFirst'));
  const result = await dialog.showSaveDialog(win, {
    title: kind === 'task' ? tr('desktop.exportExchange') : tr('desktop.exportDiagnostics'),
    defaultPath: `OPENBAKA-${kind}-${new Date().toISOString().replaceAll(':', '-')}.zip`,
    filters: [{ name: tr('desktop.zipFiles'), extensions: ['zip'] }],
  });
  if (result.canceled) return { canceled: true };
  const zip = new ZipFile();
  const { taskWithoutImages, taskImages } = await import(
    pathToFileURL(path.join(root, 'packages/host/src/report.mjs')).href
  );
  if (kind === 'task') {
    const report = tr('desktop.deviceSourceModel', {
      p0: task.title,
      p1: task.serial,
      p2: task.source,
      p3: task.model?.model || tr('desktop.localScriptModel'),
      p4: task.createdAt,
      p5: task.status,
      p6: task.prompt,
      p7: task.result || task.error || tr('desktop.finalResultYet'),
      p8: task.steps
        .map(
          (s) => `- ${s.time} · ${s.name} · ${s.status}
  ${s.summary || ''}`,
        )
        .join('\n'),
    });
    zip.addBuffer(Buffer.from(report), 'report.md');
    if (args.screenshots)
      for (const { name, screen } of taskImages(task)) {
        const image = screen.data ? screen : await rpc('screen.read', { id: screen.imageId });
        zip.addBuffer(Buffer.from(image.data, 'base64'), `screenshots/${name}`);
      }
  } else {
    const diagnostic = await rpc('diagnostics');
    zip.addBuffer(Buffer.from(JSON.stringify(diagnostic, null, 2)), 'diagnostics.json');
    zip.addBuffer(
      Buffer.from(state.logs.map((l) => `${l.time} ${l.component} ${l.message}`).join('\n')),
      'logs.txt',
    );
    if (args.tasks)
      zip.addBuffer(Buffer.from(JSON.stringify(state.tasks.map(taskWithoutImages), null, 2)), 'tasks.json');
    if (args.screenshots)
      for (const [i, task] of state.tasks.entries()) {
        for (const { name, screen } of taskImages(task)) {
          const image = screen.data ? screen : await rpc('screen.read', { id: screen.imageId });
          zip.addBuffer(Buffer.from(image.data, 'base64'), `screenshots/task-${i + 1}/${name}`);
        }
      }
  }
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(result.filePath);
    out.on('close', resolve);
    out.on('error', reject);
    zip.outputStream.on('error', reject);
    zip.outputStream.pipe(out);
    zip.end();
  });
  return { path: result.filePath };
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'kaka-image', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
if (windows) app.setAppUserModelId(windowsAppId);
if (!app.requestSingleInstanceLock({ action: pendingShellAction })) app.quit();
else {
  app.on('second-instance', (_event, _argv, _cwd, data) => dispatchShellAction(data?.action));
  app
    .whenReady()
    .then(async () => {
      ({ t: tr, setLocale } = await import(
        pathToFileURL(path.join(root, 'packages/i18n/src/index.mjs')).href
      ));
      setLocale('system', app.getLocale());
      await fsp.mkdir(dataDir, { recursive: true });
      protocol.handle('kaka-image', async (request) => {
        const url = new URL(request.url);
        if (url.hostname !== 'screen' || !/^\/[a-f0-9]{64}$/.test(url.pathname) || request.method !== 'GET')
          return new Response(null, { status: 404 });
        try {
          const image = await rpc('screen.read', { id: url.pathname.slice(1) });
          return new Response(Buffer.from(image.data, 'base64'), {
            headers: {
              'Content-Type': image.mimeType,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        } catch {
          return new Response(null, { status: 404 });
        }
      });
      win = new BrowserWindow({
        width: 1320,
        height: 900,
        minWidth: 860,
        minHeight: 640,
        show: false,
        backgroundColor: windowBackground(),
        title: 'OPENBAKA',
        icon: icon(),
        ...(process.platform === 'win32'
          ? {
              titleBarStyle: 'hidden',
              titleBarOverlay: {
                color: windowBackground(),
                symbolColor: nativeTheme.shouldUseDarkColors ? '#eeeeee' : '#222222',
                height: windowsTitleBarHeight,
              },
              autoHideMenuBar: false,
            }
          : {}),
        webPreferences: {
          preload: path.join(__dirname, '../preload/index.cjs'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          spellcheck: false,
          zoomFactor: 1,
        },
      });
      if (windows && !app.isPackaged)
        win.setAppDetails({
          appId: windowsAppId,
          appIconPath: path.join(path.dirname(icon()), 'icon.ico'),
          relaunchCommand: `"${process.execPath}" "${app.getAppPath()}"`,
          relaunchDisplayName: app.getName(),
        });
      win.once('ready-to-show', () => {
        windowPainted = true;
        showMainWindow();
      });
      if (mac)
        nativeTheme.on('updated', () => {
          if (!win.isDestroyed()) win.setBackgroundColor(windowBackground());
        });
      lockInterfaceScale(win.webContents);
      win.on('focus', () => {
        const next = loginItem();
        if (JSON.stringify(next) === JSON.stringify(loginStatus)) return;
        loginStatus = next;
        publishState();
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event, url) => {
        if (url !== pathToFileURL(path.join(__dirname, '../renderer/index.html')).href)
          event.preventDefault();
      });
      win.on('close', (event) => {
        if (quitting) return;
        event.preventDefault();
        if (state?.settings.closeBehavior === 'quit') void requestQuit();
        else win.hide();
      });
      const trayIcon = nativeImage.createFromPath(
        path.join(path.dirname(icon()), mac ? 'StatusTemplate.png' : windows ? 'icon.ico' : 'icon.png'),
      );
      if (mac) trayIcon.setTemplateImage(true);
      tray = new Tray(trayIcon);
      tray.on('double-click', showMainWindow);
      ipcMain.handle('state', async (event) => {
        requireSender(event);
        const latest = hostReady && (await rpc('state').catch(() => null));
        if (latest && hostReady)
          return {
            ...latest,
            appVersion: app.getVersion(),
            buildId,
            loginItem: (loginStatus ??= loginItem()),
          };
        if (state) return { ...state, loginItem: (loginStatus ??= loginItem()) };
        return startupError ? { startupError } : null;
      });
      ipcMain.on('phone-frame-result', (event, id, bytes) => {
        try {
          requireSender(event);
          if (!host?.connected || typeof id !== 'string') return;
          const data =
            bytes instanceof Uint8Array && bytes.byteLength <= 8 * 1024 * 1024
              ? Buffer.from(bytes).toString('base64')
              : undefined;
          host.send({ type: 'phoneFrameResult', id, data }, () => {});
        } catch {}
      });
      ipcMain.handle('command', async (event, method, args = {}) => {
        requireSender(event);
        if (typeof method !== 'string' || method.length > 80) throw new Error(tr('common.invalidAction'));
        if (method === 'draft.selectApk') throw Error(tr('common.invalidAction'));
        if (method === 'app.chooseApk') {
          const choice = await dialog.showOpenDialog(win, {
            title: tr('desktop.chooseApk'),
            properties: ['openFile'],
            filters: [{ name: 'Android APK', extensions: ['apk'] }],
          });
          if (choice.canceled) return null;
          return rpc('draft.selectApk', { file: choice.filePaths[0], sessionId: args.sessionId });
        }
        if (method === 'window.theme') {
          if (!['light', 'dark'].includes(args.theme)) throw new Error(tr('common.invalidAction'));
          updateWindowTheme(args.theme);
          return true;
        }
        if (method === 'window.menu') {
          const applicationMenu = Menu.getApplicationMenu();
          const item = applicationMenu?.items.find((item) => item.id === args.id);
          const menu = args.id === 'app' ? applicationMenu : item?.submenu;
          if (process.platform !== 'win32' || !menu) throw new Error(tr('common.invalidAction'));
          const [width, height] = win.getContentSize();
          if (![args.x, args.y].every(Number.isInteger)) throw new Error(tr('common.invalidAction'));
          openWindowMenu?.closePopup(win);
          openWindowMenu = menu;
          return new Promise((resolve) => {
            menu.popup({
              window: win,
              x: Math.max(0, Math.min(width - 1, args.x)),
              y: Math.max(0, Math.min(height - 1, args.y)),
              callback: () => {
                if (openWindowMenu === menu) openWindowMenu = null;
                resolve(true);
              },
            });
          });
        }
        if (method === 'app.copy') {
          clipboard.writeText(String(args.text || ''));
          return true;
        }
        if (method === 'app.data') return shell.openPath(dataDir);
        if (method === 'app.workspace') {
          const directory = path.join(dataDir, 'workspace');
          await fsp.mkdir(directory, { recursive: true });
          const error = await shell.openPath(directory);
          if (error) throw new Error(error);
          return true;
        }
        if (method === 'app.updateState') return appUpdates.state;
        if (method === 'app.checkUpdates') return appUpdates.check();
        if (method === 'app.installUpdate') return installUpdate();
        if (method === 'data.cleanLogs') await launchLog?.clear();
        if (method === 'app.openReleases')
          return shell.openExternal(
            distribution.edition === 'microsoft-store'
              ? `ms-windows-store://pdp/?ProductId=${distribution.storeId}`
              : releasePage,
          );
        if (method === 'app.reportContent') {
          if (!distribution.supportEmail) throw new Error(tr('common.invalidAction'));
          if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 2000)
            throw new Error(tr('host.reportDescriptionRequired'));
          const subject = encodeURIComponent('OPENBAKA AI content report');
          const body = encodeURIComponent(`OPENBAKA ${app.getVersion()}\n\n${args.text.trim()}`);
          await shell.openExternal(`mailto:${distribution.supportEmail}?subject=${subject}&body=${body}`);
          return true;
        }
        if (method === 'app.openSite') {
          const allowed = new Set([
            '/',
            '/download/',
            '/guides/',
            '/guides/remote/',
            '/guides/share/',
            '/docs/',
            '/docs/remote/',
            '/support/',
            '/privacy/',
            '/app-facts/',
          ]);
          const pathname = allowed.has(args.path) ? args.path : '/';
          if (pathname === '/privacy/' && !releaseInfo.origin) {
            const error = await shell.openPath(path.join(root, 'docs/privacy.html'));
            if (error) throw new Error(error);
            return true;
          }
          return shell.openExternal(officialUrl(pathname, String(args.locale || '')));
        }
        if (method === 'app.recoverHost') {
          startHost();
          return true;
        }
        if (method === 'app.restoreData') {
          if (state?.dataRecovery?.status !== 'blocked' || replacingHost)
            throw new Error(tr('common.localDataRestore'));
          replacingHost = true;
          try {
            let file;
            if (!args.startEmpty) {
              const choice = await dialog.showOpenDialog(win, {
                title: tr('desktop.chooseLocalData'),
                defaultPath: dataDir,
                properties: ['openFile'],
              });
              if (choice.canceled) return false;
              file = choice.filePaths[0];
            }
            await rpc('data.restoreBackup', { file });
            await closeHost();
            startHost();
            return true;
          } finally {
            replacingHost = false;
          }
        }
        if (method === 'app.cache') return { bytes: await win.webContents.session.getCacheSize() };
        if (method === 'app.cleanCache') {
          const session = win.webContents.session;
          const before = await session.getCacheSize();
          await session.clearCache();
          const bytes = await session.getCacheSize();
          return { bytes, freedBytes: Math.max(0, before - bytes) };
        }
        if (method === 'app.saveAttachment') {
          const file = await rpc('task.attachmentBytes', { id: args.id, attachmentId: args.attachmentId });
          const choice = await dialog.showSaveDialog(win, {
            title: tr('desktop.saveOriginalFile'),
            defaultPath: file.name,
          });
          if (choice.canceled) return { canceled: true };
          await fsp.writeFile(choice.filePath, Buffer.from(file.data, 'base64'));
          return { path: choice.filePath };
        }
        if (method === 'app.skillImport') {
          const choice = await dialog.showOpenDialog(win, {
            title: tr('desktop.importSkill'),
            properties: ['openFile'],
            filters: [{ name: 'SKILL.md', extensions: ['md'] }],
          });
          if (choice.canceled) return { canceled: true };
          return rpc('skills.import', { file: choice.filePaths[0] });
        }
        if (method === 'app.skillExport') {
          const choice = await dialog.showOpenDialog(win, {
            title: tr('desktop.exportSkill'),
            properties: ['openDirectory', 'createDirectory'],
          });
          if (choice.canceled) return { canceled: true };
          return rpc('skills.export', { id: args.id, directory: choice.filePaths[0] });
        }
        if (method === 'app.skillFolder') return shell.openPath(await rpc('skills.folder', { id: args.id }));
        if (method === 'app.quit') return requestQuit();
        if (method === 'app.autostart') {
          if (!loginItem().supported) throw new Error(tr('desktop.installDesktopApp'));
          try {
            app.setLoginItemSettings({ openAtLogin: args.enabled === true });
          } finally {
            loginStatus = loginItem();
            publishState();
          }
          return loginStatus;
        }
        if (method === 'app.layout') {
          win.setSize(1440, 920);
          return true;
        }
        if (method === 'app.path') {
          const r = await dialog.showOpenDialog(win, {
            title: tr('desktop.choose2', { p0: args.kind === 'adb' ? 'ADB' : 'scrcpy' }),
            properties: ['openFile'],
          });
          if (r.canceled) return null;
          const version = await promisify(execFile)(
            r.filePaths[0],
            [args.kind === 'adb' ? 'version' : '--version'],
            { timeout: 8000, windowsHide: true },
          );
          if (!new RegExp(args.kind === 'adb' ? 'Android Debug Bridge' : 'scrcpy').test(version.stdout))
            throw new Error(tr('desktop.selectedProgramMatch'));
          return r.filePaths[0];
        }
        if (method === 'app.exportTask') return saveZip(event, 'task', args);
        if (method === 'app.exportDiagnostics') return saveZip(event, 'diagnostics', args);
        if (method === 'app.saveImage') {
          const t = state.tasks.find((t) => t.id === args.taskId);
          const s = args.context
            ? args.updateId
              ? t?.updates?.find((u) => u.id === args.updateId)?.contextScreen
              : t?.contextScreen
            : args.taskId
              ? t?.screenshots[args.index]
              : args.preview || state.screen;
          if (!s) throw new Error(tr('common.screenSave'));
          if (
            args.preview &&
            (typeof s.data !== 'string' ||
              s.data.length > Math.ceil((32 * 1024 * 1024) / 3) * 4 ||
              !s.data.startsWith('iVBORw0KGgo') ||
              !Number.isFinite(Date.parse(s.capturedAt)))
          )
            throw new Error(tr('common.screenSave'));
          const r = await dialog.showSaveDialog(win, {
            defaultPath: `phone-${new Date(s.capturedAt).toISOString().replaceAll(':', '-')}.png`,
            filters: [{ name: tr('desktop.pngImages'), extensions: ['png'] }],
          });
          if (r.canceled) return { canceled: true };
          const image = s.data ? s : await rpc('screen.read', { id: s.imageId });
          await fsp.writeFile(r.filePath, Buffer.from(image.data, 'base64'));
          return { path: r.filePath };
        }
        if (
          method === 'data.restoreBackup' ||
          !/^(state|appExperience\.(?:list|manage)$|phone\.network\.(?:start|stop)$|service\.|device\.|screen\.|task\.|schedule\.(?:save|enable|remove|run)$|queue\.|model\.|decision\.(?:save|test)$|privacy\.(?:accept|revoke)$|settings\.|draft\.|onboarding\.|wechat\.|channels\.|skills\.|diagnostics$|data\.)/.test(
            method,
          )
        )
          throw new Error(tr('desktop.unknownAction'));
        return rpc(method, args);
      });
      await win.loadFile(path.join(__dirname, '../renderer/index.html'));
      menus();
      startHost();
      if (appUpdates.state.status === 'idle') {
        setTimeout(() => void appUpdates.check(), 10000).unref();
        setInterval(() => void appUpdates.check(), 6 * 60 * 60 * 1000).unref();
      }
    })
    .catch((error) => {
      dialog.showErrorBox(tr('desktop.kakabakaStart'), error.message);
      app.exit(1);
    });
  app.on('before-quit', (event) => {
    if (!quitting) {
      event.preventDefault();
      requestQuit();
    }
  });
  app.on('activate', showMainWindow);
  app.on('window-all-closed', () => {});
}
