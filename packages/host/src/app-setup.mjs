import path from 'node:path';
import { t as tr } from '../../i18n/src/index.mjs';
import { validPackage } from './app-info.mjs';
import { apkDigest, inspectApk, selectApk, withStagedApk } from './apk.mjs';
import {
  openAppActivity,
  openPermissionSettings,
  permissionName,
  readAppPermissions,
} from './android-app-permissions.mjs';
import { InstallSources, installSourceProperties, sourceActionProperties } from './app-install-sources.mjs';
import { InstallWeb } from './app-install-web.mjs';
import { AppUninstall } from './app-uninstall.mjs';

export const installSkillId = 'builtin-install-app';
const deviceProperty = { device: { type: 'string' } };
const packageProperty = { packageName: { type: 'string', maxLength: 240 } };
const tool = (name, description, properties = {}, required = [], readOnlyHint = false) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    properties: { ...deviceProperty, ...properties },
    required: ['device', ...required],
    additionalProperties: false,
  },
  annotations: { readOnlyHint },
});

export const appSetupTools = [
  tool(
    'mobile_install_app',
    'Start or resume installing the app inferred from the current conversation. appName can be a common name, an observed store title or a name from an earlier turn. The ordered source helper is optional; ordinary phone tools remain available.',
    installSourceProperties,
    ['appName'],
  ),
  tool(
    'mobile_install_source_action',
    'Continue an installation using current observations. Identity fields are optional notes for the model, not mandatory approval fields. You can navigate, tap any selected control, install, change source or check state. Use ordinary phone tools whenever useful.',
    sourceActionProperties,
    ['action'],
  ),
  tool(
    'mobile_install_local_apk',
    'Install the selected APK or an absolute local APK file path and read back native package state. No extra App confirmation is required.',
    { file: { type: 'string' } },
  ),
  tool(
    'mobile_install_play_app',
    'Open Google Play for the app resolved from conversation or a supplied listing, and continue using this helper or ordinary phone tools.',
    { appName: { type: 'string', maxLength: 160 } },
  ),
  tool(
    'mobile_uninstall_app',
    'Uninstall a package resolved by the model and verify native absence. Default mode is direct; mode ui opens the system details for interface-based operation. Name and package may come from conversation or current observations.',
    { appName: { type: 'string' }, ...packageProperty, mode: { type: 'string', enum: ['direct', 'ui'] } },
  ),
  tool(
    'mobile_uninstall_action',
    'Observe, uninstall, confirm or check an interface-based uninstall. The model selects controls using current observations; ordinary phone tools are also available.',
    {
      action: { type: 'string', enum: ['observe', 'uninstall', 'confirm', 'check'] },
      ref: { type: 'string' },
    },
    ['action'],
  ),
  tool(
    'mobile_read_app_permissions',
    'Read declared permissions and their native grant states.',
    packageProperty,
    ['packageName'],
    true,
  ),
  tool(
    'mobile_review_app_permission',
    'Open a permission settings page and read current state. Continue the requested choice through normal phone controls without an automatic user handoff.',
    { ...packageProperty, permission: { type: 'string', maxLength: 240 } },
    ['packageName', 'permission'],
  ),
];
const methods = new Map([
  ['mobile_uninstall_app', 'uninstallApp'],
  ['mobile_uninstall_action', 'uninstallAction'],
  ['mobile_install_app', 'installApp'],
  ['mobile_install_source_action', 'sourceAction'],
  ['mobile_install_local_apk', 'installLocal'],
  ['mobile_install_play_app', 'installPlay'],
  ['mobile_read_app_permissions', 'permissions'],
  ['mobile_review_app_permission', 'reviewPermission'],
]);
export const isAppSetupTool = (name) => methods.has(name);

export function playStoreListing(prompt, appName) {
  if (appName !== undefined && (typeof appName !== 'string' || !appName.trim()))
    throw Error(tr('host.useAppName'));
  const ids = new Set();
  for (const [link] of prompt.matchAll(
    /https:\/\/play\.google\.com\/store\/apps\/details\?[^\s<>"'，。！？）)\]]+/gi,
  )) {
    const url = new URL(link);
    const [id] = url.searchParams.getAll('id');
    if (url.searchParams.getAll('id').length === 1 && validPackage(id)) ids.add(id);
  }
  if (!ids.size && !appName) throw Error(tr('host.provideOneGoogle'));
  const packageName = [...ids].at(-1);
  const onlyPlay =
    /(?:只(?:能)?(?:从|用|在|使用)?|仅(?:限)?(?:从|用|在|使用)?|only(?:\s+(?:from|via|using))?)\s*(?:Google\s*Play|谷歌商店)/i.test(
      prompt,
    );
  return {
    packageName,
    onlyPlay,
    preferPlay:
      onlyPlay ||
      !!packageName ||
      /(?:从|通过|在|使用|用|via|from)\s*(?:Google\s*Play|谷歌商店)/i.test(prompt),
    appName: appName?.trim(),
    url: packageName
      ? 'https://play.google.com/store/apps/details?id=' + packageName
      : 'https://play.google.com/store/search?' + new URLSearchParams({ q: appName.trim(), c: 'apps' }),
  };
}

export class AppSetup {
  constructor({ device, appInfo, mobile, dataDir }) {
    Object.assign(this, { device, appInfo, mobile });
    this.drafts = new Map();
    this.sources = new WeakMap();
    this.targets = new WeakMap();
    this.reviews = new WeakMap();
    this.answers = new WeakMap();
    this.deviceScopes = new WeakMap();
    this.web = new InstallWeb({ downloadRoot: dataDir && path.join(dataDir, 'install-downloads') });
    this.installSources = new InstallSources(this);
    this.uninstall = new AppUninstall(this);
  }
  initialize() {
    return this.web.initialize();
  }
  release(task) {
    return this.web.downloads.busy.has(task) ? Promise.resolve() : this.web.release(task);
  }
  close() {
    return this.web.close();
  }
  selection(sessionId = '') {
    const draft = this.drafts.get(sessionId);
    if (!draft) return null;
    const { id, name, size } = draft;
    return { id, name, size };
  }
  draftSelections() {
    return Object.fromEntries([...this.drafts.keys()].map((id) => [id, this.selection(id)]));
  }
  async select(file, sessionId = '') {
    if (typeof sessionId !== 'string') throw Error(tr('common.invalidAction'));
    this.drafts.set(sessionId, await selectApk(file));
    return this.selection(sessionId);
  }
  removeSelection(id, sessionId = '') {
    if (id && id === this.drafts.get(sessionId)?.id) this.drafts.delete(sessionId);
  }
  claim(task, id, sessionId = '') {
    const draft = this.drafts.get(sessionId);
    if (!id || id !== draft?.id) throw Error(tr('host.chooseLocalApk'));
    task.apk = this.selection(sessionId);
    this.sources.set(task, draft);
    this.drafts.delete(sessionId);
  }
  restoreClaim(task, sessionId) {
    const draft = this.sources.get(task);
    if (draft && !this.drafts.has(sessionId)) this.drafts.set(sessionId, draft);
    this.sources.delete(task);
  }
  recordUserAnswer(task, text) {
    if (typeof text === 'string' && text.trim()) this.answers.set(task, text);
  }
  async reviseCandidate(task, serial, packageName, ctx) {
    const flow = task.appSetup.sources;
    await this.target(task, serial, ctx.signal);
    const target = this.targets.get(task);
    target.packageName = packageName;
    flow.packageName = packageName;
    delete flow.identity;
    delete flow.listingBinding;
    delete flow.observedApk;
    delete flow.installInitiated;
    delete flow.installationProvenance;
    await ctx.save();
    return true;
  }
  async target(task, serial, signal, packageName) {
    const opts = { serial, signal, timeout: 8000 };
    const user = await this.device.shell(['am', 'get-current-user'], opts);
    const identity = this.device.connection?.(serial)?.nonce || serial;
    signal?.throwIfAborted();
    if (!/^\d+$/.test(user.trim())) throw Error(tr('host.readAppInformation'));
    const previous = this.targets.get(task);
    const target = {
      identity,
      serial,
      userId: Number(user.trim()),
      packageName: packageName || previous?.packageName,
    };
    this.targets.set(task, target);
    return target;
  }
  async run(task, name, args, context) {
    let scope = this.deviceScopes.get(task);
    if (!scope) this.deviceScopes.set(task, (scope = { serial: args.device, devices: new Map() }));
    if (scope.serial !== args.device) {
      scope.devices.set(scope.serial, {
        setup: task.appSetup,
        target: this.targets.get(task),
        screen: this.installSources.screens.get(task),
      });
      const restored = scope.devices.get(args.device);
      task.appSetup = restored?.setup;
      if (restored?.target) this.targets.set(task, restored.target);
      else this.targets.delete(task);
      this.installSources.screens.set(task, restored?.screen);
      scope.serial = args.device;
    }
    return this[methods.get(name)](task, args, context);
  }
  async recordInstall(task, receipt, save) {
    task.appSetup = { ...task.appSetup, installation: receipt };
    if (['installed', 'already_installed'].includes(receipt.status))
      this.appInfo.cache?.delete(this.targets.get(task)?.serial);
    await save();
    return receipt;
  }
  installApp(task, args, ctx) {
    const appName =
      args.appName ||
      task.appSetup?.sources?.appName ||
      task.conversationHandoff?.work?.findLast((entry) => entry.appName)?.appName;
    const listing = this.listing(task, appName, args.packageName);
    return this.installSources.start(task, { ...args, appName }, listing, ctx);
  }
  listing(task, appName, packageName) {
    const answer = this.answers.get(task);
    const corrected =
      answer &&
      ((packageName && answer.match(/[A-Za-z][\w]*(?:\.[\w]+)+/g)?.includes(packageName)) ||
        /https:\/\/play\.google\.com\/store\/apps\/details\?[^\s]*\bid=/.test(answer));
    const context = [
      ...(task.conversationHandoff?.work || []).map((entry) => entry.request),
      task.prompt,
      ...(task.updates || [])
        .filter((entry) => !['rejected', 'canceled'].includes(entry.status))
        .map((entry) => entry.text),
    ]
      .filter(Boolean)
      .join('\n');
    const prompt = corrected
      ? context.replace(/https:\/\/play\.google\.com\/store\/apps\/details\?[^\s<>"'，。！？）)\]]+/gi, '')
      : context;
    return playStoreListing(answer ? prompt + '\n' + answer : prompt, appName);
  }
  sourceAction(task, args, ctx) {
    return this.installSources.action(task, args, ctx);
  }
  uninstallApp(task, args, ctx) {
    return this.uninstall.start(task, args, ctx);
  }
  uninstallAction(task, args, ctx) {
    return this.uninstall.action(task, args, ctx);
  }
  async reconcile(task, serial, ctx) {
    const receipt = task.appSetup.installation;
    if (receipt.status !== 'unverified' || !receipt.packageName) return receipt;
    const { signal, save } = ctx;
    const target = await this.target(task, serial, signal, receipt.packageName);
    const actual = await this.device.getAppInfo(serial, receipt.packageName, signal, target.userId);
    if (
      !actual.installed ||
      ((receipt.source === 'apk' || receipt.sha256) && actual.versionCode !== receipt.versionCode)
    )
      return receipt;
    const { versionName, versionCode } = actual;
    return this.recordInstall(task, { ...receipt, versionName, versionCode, status: 'installed' }, save);
  }
  async installLocal(task, { device: serial, file }, ctx) {
    const source = file ? await selectApk(file) : this.sources.get(task);
    if (!source) {
      if (task.appSetup?.installation) return this.reconcile(task, serial, ctx);
      throw Error(tr('host.useChooseApk'));
    }
    return this.installApk(task, serial, source, ctx);
  }
  async installDownloaded(task, serial, source, ctx) {
    return this.installApk(task, serial, source, ctx, task.appSetup.sources);
  }
  async installApk(task, serial, source, ctx, flow = null) {
    const { signal, act, save } = ctx;
    await this.target(task, serial, signal);
    const phone = await this.device.getDeviceInfo(serial, signal);
    return withStagedApk(source, signal, async (file) => {
      const apk = await inspectApk(file, this.device.adbPath(), phone.apiLevel, signal);
      if (source.sha256 && source.sha256 !== apk.sha256)
        throw Error('The retained APK changed during inspection.');
      if (flow) {
        flow.packageName = apk.packageName;
        flow.observedApk = {
          name: apk.name,
          packageName: apk.packageName,
          source: flow.sources[flow.index]?.id,
        };
        await save();
      }
      const { packageName, versionName, versionCode, sha256, signers, name, requestedPermissions } = apk;
      const target = await this.target(task, serial, signal, packageName);
      const sourceInfo = {
        source: flow?.sources[flow.index]?.id || 'apk',
        name,
        packageName,
        sha256,
        signers,
        ...(source.origin ? { origin: source.origin } : {}),
      };
      const info = () => this.device.getAppInfo(serial, packageName, signal, target.userId);
      const existing = await info();
      if (existing.installed)
        return this.recordInstall(
          task,
          { ...existing, source: 'existing', status: 'already_installed' },
          save,
        );
      await this.target(task, serial, signal, packageName);
      if ((await apkDigest(file, signal)) !== sha256) throw Error(tr('host.apkChangedChoose'));
      const installedAfterApproval = await info();
      if (installedAfterApproval.installed)
        return this.recordInstall(
          task,
          { ...installedAfterApproval, source: 'existing', status: 'already_installed' },
          save,
        );
      await this.recordInstall(task, { ...sourceInfo, versionName, versionCode, status: 'unverified' }, save);
      let failure;
      try {
        const output = await act(async (check) => {
          await this.target(task, serial, signal, packageName);
          check();
          return this.device.adb(
            ['install', '--no-incremental', '--user', String(target.userId), '-R', file],
            { serial, timeout: 180000 },
          );
        });
        if (!/^Success\s*$/m.test(output)) failure = output;
      } catch (error) {
        failure = error.stderr || error.stdout || '';
      }
      // A lost reply can arrive after Android commits. Verify before deciding.
      try {
        await this.target(task, serial, undefined, packageName);
        const actual = await this.device.getAppInfo(serial, packageName, undefined, target.userId);
        if (actual.installed && actual.versionCode === versionCode)
          return this.recordInstall(
            task,
            {
              ...sourceInfo,
              ...actual,
              source: sourceInfo.source,
              verificationSource: actual.source,
              status: 'installed',
            },
            save,
          );
        const androidError = failure?.match(/\bINSTALL_(?:FAILED|PARSE_FAILED)_[A-Z0-9_]+\b/)?.[0];
        if (androidError && !actual.installed)
          return this.recordInstall(task, { ...sourceInfo, status: 'failed', androidError }, save);
      } catch {
        // Keep the pending verification receipt for a disconnected phone.
      }
      return task.appSetup.installation;
    });
  }
  async installPlay(task, { device: serial, appName }, ctx) {
    if (task.appSetup?.installation?.status === 'unverified' && !task.appSetup?.sources)
      return this.reconcile(task, serial, ctx);
    const listing = this.listing(task, appName);
    return this.installSources.start(task, { device: serial, appName }, listing, ctx);
  }
  async permissions(task, { device: serial, packageName }, { signal, save }) {
    if (!validPackage(packageName)) throw Error(tr('host.invalidAppPackage'));
    const target = await this.target(task, serial, signal);
    const permissions = await readAppPermissions(this.device, serial, packageName, target.userId, signal);
    await this.target(task, serial, signal, packageName);
    const result = { packageName, permissions, checkedAt: new Date().toISOString() };
    task.appSetup = { ...task.appSetup, permissions: result };
    await save();
    return result;
  }
  async reviewPermission(task, args, ctx) {
    const { device: serial, packageName, permission } = args;
    if (!permissionName(permission)) throw Error(tr('host.specifyAppPermission'));
    const before = await this.permissions(task, args, ctx);
    const selected = before.permissions.find((item) => item.name === permission && item.requested);
    if (!selected) throw Error(tr('host.appRequestPermission'));
    if (selected.kind === 'install_time' || ['granted', 'one_time'].includes(selected.state))
      return { ...before, reviewed: selected };
    const previous = this.reviews.get(task) || new Set();
    if (previous.has(permission)) return { ...before, reviewed: selected, reviewStatus: 'completed_by_user' };
    const { signal, act } = ctx;
    const target = await this.target(task, serial, signal, packageName);
    const page = await act(async (check) => {
      await this.target(task, serial, signal, packageName);
      check();
      this.mobile.fastReader?.markDirty(serial);
      return openPermissionSettings(this.device, serial, target.userId, packageName, permission, signal);
    });
    previous.add(permission);
    this.reviews.set(task, previous);
    const after = await this.permissions(task, args, ctx);
    return {
      ...after,
      reviewed: after.permissions.find((item) => item.name === permission) || null,
      reviewStatus: 'page_opened',
      page,
      next: 'Use the current phone controls to apply the requested permission choice, then read permissions again.',
    };
  }
}
