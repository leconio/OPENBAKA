import { createHash, randomUUID } from 'node:crypto';
import { Store, now } from './storage.mjs';
import { hasPrivateBlock, redactPrivate } from './memory-privacy.mjs';
import { matchingElements, validateSelector } from './android-observation.mjs';
import { validObservationPackage } from './phone-observation.mjs';
import { memoryScope, memorySearchTokens } from './task-memory.mjs';

const READ = 'mobile_list_elements_on_screen';
const LAUNCH = 'mobile_launch_app';
const TAP = 'mobile_click_on_screen_at_coordinates';
const BACK = 'mobile_press_button';
const SWIPE = 'mobile_swipe_on_screen';
const optOut =
  /(?:别|不要|不用|无需|不必|禁止)(?:再|主动|自动|长期)?(?:记(?:住|录)?|保存|学习)|忘记.{0,10}(?:经验|路线|路径)|\b(?:forget|(?:do not|don't|never)\s+(?:remember|record|save|learn))\b/i;
const sensitive =
  /(?:密码|验证码|支付|付款|发送|删除|卸载|购买|下单|提交|登录|授权|允许|转账|清除|清空|移除|重置|禁用|注册|登出|退出登录|确认)|\b(?:password|passcode|sign[ -]?(?:in|up|out)|log[ -]?(?:in|out)|checkout|purchase|buy|pay|send|delete|remove|reset|clear|disable|uninstall|submit|allow|transfer|confirm)\b/i;
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalized = (text) => text.normalize('NFKC').trim();
const purpose = (text) => normalized(text).toLowerCase();
const label = (element) => normalized(element.text || element.label || '');
const safeTitle = (value) =>
  typeof value === 'string' &&
  /\S/u.test(value) &&
  value.length <= 100 &&
  !hasPrivateBlock(value) &&
  !sensitive.test(value) &&
  !/[\r\n@]|https?:|\d{4,}/i.test(value);
const mayLearn = (task) =>
  !task.scheduled &&
  !task.apk &&
  !task.contextScreen &&
  !task.attachments?.length &&
  task.skillContext?.mode !== 'selected' &&
  !task.updates?.some((update) => update.contextScreen || update.attachments?.length) &&
  ![task.prompt, ...(task.updates || []).map((update) => update.text)].some(
    (value) => optOut.test(value || '') || hasPrivateBlock(value || ''),
  );

export const appExperienceListTool = {
  name: 'app_experience_list',
  description:
    'Find verified Android routes by exact packageName for the current app task. Omit packageName only to inspect experiences the user asked to manage.',
  inputSchema: {
    type: 'object',
    properties: { packageName: { type: 'string' } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};
export const reuseAppExperienceTool = {
  name: 'mobile_reuse_app_experience',
  description:
    'Inspect a matching Android app experience without gesturing when step is omitted. Inspect the returned live page and proposed next.action. To authorize exactly that one action under the current user request, call again with its next.step token. Each response offers at most one further step for your independent decision. The app must already be in the foreground. If evidence is unavailable or a step may have run, reobserve and continue the current task; never blindly repeat an action.',
  inputSchema: {
    type: 'object',
    properties: { device: { type: 'string' }, id: { type: 'string' }, step: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  },
};
export const reportAppExperienceTool = {
  name: 'mobile_report_app_experience',
  description:
    'At the end of a successful Android read-only navigation or query, report the reusable purpose and a distinctive exact element from the current destination page. Use the actual Android packageName. The host checks the live screen and records the observed route only when the task finishes. Use a short generic title without user data. Call after verifying the result, before the final reply.',
  inputSchema: {
    type: 'object',
    properties: {
      device: { type: 'string' },
      packageName: { type: 'string' },
      title: { type: 'string' },
      target: {
        type: 'object',
        properties: { text: { type: 'string' }, identifier: { type: 'string' }, type: { type: 'string' } },
      },
      replaceId: { type: 'string' },
    },
    required: ['packageName', 'title', 'target'],
    additionalProperties: false,
  },
};
export const manageAppExperienceTool = {
  name: 'app_experience_manage',
  description:
    'When the user explicitly asks to stop using, enable, or forget a verified Android route, obtain its exact id with app_experience_list and apply that change.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      action: { type: 'string', enum: ['disable', 'enable', 'forget'] },
    },
    required: ['id', 'action'],
    additionalProperties: false,
  },
};
export const appExperienceTools = [
  appExperienceListTool,
  reuseAppExperienceTool,
  reportAppExperienceTool,
  manageAppExperienceTool,
];

function locator(element) {
  // Labels, including dynamic labels in an app, stay out of the stored route.
  const identifier = /^[a-zA-Z0-9_.]+:id\/[a-zA-Z0-9_]+$/.test(element.identifier) ? element.identifier : '';
  const text = label(element);
  return identifier || text ? { identifier, type: element.type, labelHash: text ? digest(text) : '' } : null;
}

export function appExperiencePage(snapshot, state) {
  if (!snapshot || state?.kind !== 'ready') return null;
  const image = snapshot.mode === 'image';
  if (image && (!snapshot.window || !snapshot.packageName || !snapshot.focus)) return null;
  const elements = snapshot.elements.flatMap((el, index) => {
    if (el.package === 'com.android.systemui' || (image && el.confidence < 80)) return [];
    return [
      { ...el, ...(image && { package: snapshot.packageName }), ref: `${snapshot.prefix}_${index + 1}` },
    ];
  });
  const owners = new Set(elements.map((element) => element.package).filter(Boolean));
  const [packageName] = owners;
  if (
    owners.size !== 1 ||
    !validObservationPackage(packageName) ||
    elements.some((el) => el.password) ||
    (image &&
      /credential|password|permissioncontroller|intentresolver|packageinstaller/i.test(snapshot.window))
  )
    return null;
  const layout = elements
    .map((el) => JSON.stringify([el.type, el.identifier, label(el), el.selected, el.checked, el.enabled]))
    .sort();
  return {
    packageName,
    mode: image ? 'image' : 'accessibility',
    key: digest(image ? [snapshot.window, layout] : layout),
    fingerprint: snapshot.fingerprint,
    settled: snapshot.settled,
    elements,
    ...(image && { frame: snapshot }),
  };
}

const contains = (outer, inner) =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width &&
  outer.y + outer.height >= inner.y + inner.height;

const overlaps = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function sameImageLayout(previous, current) {
  const source = previous?.frame;
  const frame = current.frame;
  if (
    !source ||
    !frame ||
    source.connection !== frame.connection ||
    source.inputWidth !== frame.inputWidth ||
    source.inputHeight !== frame.inputHeight
  )
    return false;
  const matches = previous.elements.filter((element) =>
    current.elements.some(
      (candidate) => label(element) === label(candidate) && overlaps(element.rect, candidate.rect),
    ),
  );
  return (
    matches.length >= Math.max(2, Math.ceil(Math.min(previous.elements.length, current.elements.length) / 2))
  );
}

const sameImageWindow = (source, frame) =>
  source &&
  frame &&
  source.focus === frame.focus &&
  source.connection === frame.connection &&
  source.inputWidth === frame.inputWidth &&
  source.inputHeight === frame.inputHeight;

function visibleImageLabels(page) {
  return new Set(page.elements.map(label).filter(Boolean).map(digest));
}

function matchesImageSource(source, page) {
  if (!Array.isArray(source?.labels) || source.window !== page.frame?.window) return false;
  const current = visibleImageLabels(page);
  const matched = source.labels.filter((text) => current.has(text)).length;
  return matched >= Math.max(3, Math.ceil(Math.max(source.labels.length, current.size) * 0.75));
}

function navigationControl(page, element) {
  if (!element?.enabled || element.package !== page.packageName) return false;
  const area = (el) => el.rect.width * el.rect.height;
  const button =
    element.clickable && !element.scrollable
      ? element
      : page.elements
          .filter(
            (el) =>
              el.enabled &&
              el.clickable &&
              !el.scrollable &&
              el.package === page.packageName &&
              contains(el.rect, element.rect),
          )
          .sort((a, b) => area(a) - area(b))[0];
  return (
    (button || label(element)) &&
    !page.elements.some(
      (el) =>
        contains((button || element).rect, el.rect) &&
        (el.editable || el.checkable || el.password || el.range || sensitive.test(label(el))),
    )
  );
}

function findControl(page, target, { actionable = false } = {}) {
  const matches = page.elements.filter(
    (el) =>
      el.enabled &&
      el.package === page.packageName &&
      el.type === target.type &&
      (!target.identifier || el.identifier === target.identifier) &&
      (!target.labelHash || digest(label(el)) === target.labelHash) &&
      (!actionable || navigationControl(page, el)),
  );
  return matches.length === 1 ? matches[0] : null;
}

const canScroll = (page) =>
  page.mode === 'image' ||
  page.elements.some((el) => el.package === page.packageName && el.enabled && el.scrollable);
const sameGoal = (left, right) =>
  (left?.type === 'VisualText') !== (right?.type === 'VisualText')
    ? Boolean(left?.labelHash && left.labelHash === right?.labelHash)
    : left?.identifier === right?.identifier &&
      left?.type === right?.type &&
      left?.labelHash === right?.labelHash;
const sameDestination = (left, right) =>
  left.scope === right.scope &&
  left.packageName === right.packageName &&
  purpose(left.title) === purpose(right.title) &&
  sameGoal(left.goal, right.goal);
const commonTerms = new Set([
  '打开',
  '查看',
  '查询',
  '看看',
  '进入',
  '请帮',
  '帮我',
  '一下',
  '页面',
  '选项',
  '设置',
  'open',
  'view',
  'show',
  'look',
  'find',
  'check',
  'page',
  'app',
  'the',
  'for',
  'please',
  'settings',
]);

function routeRelevance(row, query) {
  const matches = [...memorySearchTokens(row.title)].filter(
    (word) => !commonTerms.has(word) && query.has(word),
  );
  if (query.has(row.packageName.toLowerCase())) return 100 + matches.length;
  return matches.length >= 2 ? matches.length : 0;
}

function routeSummary(row) {
  return {
    id: row.id,
    title: row.title,
    packageName: row.packageName,
    actions: row.steps.length,
    enabled: row.enabled,
    sourceTaskId: row.sourceTaskId,
    verifiedAt: row.verifiedAt,
    versionCode: row.versionCode,
    scope: row.scope === 'global' ? 'shared' : 'channel',
    channel: row.channel || null,
  };
}

export class AppExperience {
  constructor(dataDir, vault) {
    this.store = new Store(dataDir, 'app-experience.json');
    this.vault = vault;
    this.routes = [];
    this.chain = Promise.resolve();
    this.traces = new WeakMap();
    this.excluded = new WeakSet();
    this.pendingManagement = new Map();
    this.channelRevisions = new Map();
    this.revision = 0;
  }

  initialize() {
    this.loading ||= (async () => {
      const saved = await this.store.load();
      if (!saved) return;
      if (saved.version !== 1 || typeof saved.sealed !== 'string')
        throw Error('Invalid App experience store');
      const routes = JSON.parse(await this.vault.open(saved.sealed));
      if (!Array.isArray(routes)) throw Error('Invalid App experience routes');
      this.routes = routes.map((row) => ({
        ...row,
        revision: row.revision || randomUUID(),
        // Older builds could attach a route to a different destination.
        variants: (row.variants || []).filter((variant) => sameGoal(row.goal, variant.goal)),
      }));
    })();
    return this.loading;
  }

  find(scope, id) {
    return this.routes.find((row) => row.scope === scope && row.id === id);
  }

  isCurrent(scope, id, revision) {
    return !this.pendingManagement.has(id) && this.find(scope, id)?.revision === revision;
  }

  desktopRecord(id) {
    return this.routes.find((row) => row.id === id);
  }

  summary(id) {
    const row = this.desktopRecord(id);
    return row ? routeSummary(row) : null;
  }

  async desktopList() {
    await this.initialize();
    await this.chain;
    return [...this.routes].sort((a, b) => b.verifiedAt.localeCompare(a.verifiedAt)).map(routeSummary);
  }

  async list(scope, packageName, { enabled = false } = {}) {
    await this.initialize();
    await this.chain;
    return this.routes
      .filter(
        (row) =>
          row.scope === scope &&
          (!packageName || row.packageName === packageName) &&
          (!enabled || row.enabled),
      )
      .sort((a, b) => b.verifiedAt.localeCompare(a.verifiedAt))
      .map(routeSummary);
  }

  async candidates(scope, message = '') {
    const query = memorySearchTokens(redactPrivate(message));
    if (!query.size) return [];
    return (await this.list(scope, null, { enabled: true }))
      .map((row) => ({ row, score: routeRelevance(row, query) }))
      .filter(({ score }) => score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, 8)
      .map(({ row: { id, packageName, title } }) => ({ id, packageName, title }));
  }

  binding(task, state) {
    const channel =
      !task.source || task.source === 'desktop'
        ? null
        : task.channelId || (task.source === 'wechat' ? 'wechat-clawbot' : task.source);
    return {
      scope: memoryScope(task, state),
      channel,
      version: this.channelRevisions.get(channel) || 0,
    };
  }

  invalidateChannel(channel) {
    this.channelRevisions.set(channel, (this.channelRevisions.get(channel) || 0) + 1);
  }

  sameBinding(left, right) {
    return left.scope === right.scope && left.channel === right.channel && left.version === right.version;
  }

  mutate(check, edit) {
    const operation = this.chain.then(async () => {
      await this.initialize();
      check();
      const next = structuredClone(this.routes);
      const result = edit(next);
      if (!result) return null;
      const sealed = await this.vault.seal(JSON.stringify(next));
      await this.store.save({ version: 1, sealed }, { beforeCommit: check });
      this.routes = next;
      this.revision++;
      return result;
    });
    this.chain = operation.catch(() => {});
    return operation;
  }

  async manage(scope, id, action, check = () => {}) {
    if (!['disable', 'enable', 'forget'].includes(action)) throw Error('Invalid App experience action');
    await this.initialize();
    if (!this.find(scope, id)) throw Error('App experience not found');
    // Disarm outstanding steps as soon as a change is requested.
    const request = {};
    this.pendingManagement.set(id, request);
    return this.mutate(check, (next) => {
      const index = next.findIndex((row) => row.scope === scope && row.id === id);
      if (index < 0) throw Error('App experience not found');
      if (action === 'forget') {
        next.splice(index, 1);
        return { id, forgotten: true };
      }
      next[index].enabled = action === 'enable';
      next[index].revision = randomUUID();
      return routeSummary(next[index]);
    }).finally(() => {
      if (this.pendingManagement.get(id) === request) this.pendingManagement.delete(id);
    });
  }

  begin(task, revision, binding) {
    let trace = this.traces.get(task);
    if (!trace) {
      trace = { revision, binding, steps: [], knownRoutes: this.routes };
      this.traces.set(task, trace);
    }
    return trace;
  }

  trace(task, device, revision, binding) {
    const trace = this.begin(task, revision, binding);
    if (
      (trace.device && trace.device !== device) ||
      trace.revision !== revision ||
      !this.sameBinding(trace.binding, binding)
    )
      return null;
    trace.device ??= device;
    return trace;
  }

  page(task, device, revision, binding) {
    const page = this.trace(task, device, revision, binding)?.page;
    return page?.settled ? page : null;
  }

  observe(task, device, revision, snapshot, state, binding) {
    const trace = this.trace(task, device, revision, binding);
    if (!trace) return;
    const page = appExperiencePage(snapshot, state);
    const pending = trace.pending;
    const previous = trace.page;
    trace.pending = null;
    trace.page = page;
    if (!page) {
      if (pending?.mode === 'image') trace.pending = pending;
      else if (pending) trace.steps = [];
      return;
    }
    if (!pending) {
      const last = trace.steps.at(-1);
      if (last && last.to !== page.key) {
        // A later OCR read can refine the destination as the same view settles.
        if (
          last.to === previous?.key &&
          (sameImageWindow(trace.imageArrival, page.frame) ||
            (previous.frame?.focus === page.frame?.focus && sameImageLayout(previous, page)))
        )
          last.to = page.key;
        else trace.steps = [];
      }
      return;
    }
    if (pending.packageName !== page.packageName || pending.mode !== page.mode) {
      trace.steps = [];
      return;
    }
    if (
      pending.source &&
      pending.source.frame.focus !== page.frame.focus &&
      sameImageLayout(pending.source, page)
    ) {
      // The Android focus can change before the old view has finished drawing.
      trace.pending = pending;
      return;
    }
    if (pending.from === page.key) return;
    const sameLabel =
      page.mode === 'image' && pending.target && pending.focus === page.frame.focus
        ? findControl(page, pending.target)
        : null;
    if (sameLabel && overlaps(pending.rect, sameLabel.rect)) {
      // A label in the same place cannot distinguish an in-place toggle from navigation.
      trace.steps = [];
      return;
    }
    // A detour that returns to the same page contributes no steps to replay.
    const loop = trace.steps.findIndex((step) => step.from === page.key);
    if (loop >= 0) trace.steps.splice(loop);
    else {
      trace.steps.push({
        from: pending.from,
        to: page.key,
        ...(pending.target ? { target: pending.target } : {}),
        ...(pending.direction ? { direction: pending.direction } : {}),
        ...(pending.source &&
          pending.target && {
            imageSource: {
              window: pending.source.frame.window,
              labels: [...visibleImageLabels(pending.source)],
            },
          }),
      });
      trace.imageArrival = page.frame && pending.focus !== page.frame.focus ? page.frame : null;
    }
  }

  action(task, device, revision, name, args, succeeded, binding) {
    const trace = this.trace(task, device, revision, binding);
    if (!trace) return;
    const page = trace.page;
    trace.candidate = trace.page = trace.pending = null;
    trace.imageArrival = null;
    const element = page?.elements.find((el) => el.ref === args.ref);
    const canTap = name === TAP && element && navigationControl(page, element);
    const target = canTap ? locator(element) : null;
    const verticalSwipe = name === SWIPE && ['up', 'down'].includes(args.direction);
    const direction =
      verticalSwipe && args.x == null && args.y == null && page?.settled && canScroll(page)
        ? args.direction
        : null;
    // The Android reader freshly checks a tapped ref against its source
    // snapshot before dispatch, even when that earlier snapshot was settling.
    if (
      succeeded &&
      page &&
      (target || direction || (page.settled && name === BACK && args.button === 'BACK'))
    ) {
      trace.pending = {
        packageName: page.packageName,
        mode: page.mode,
        from: page.key,
        target,
        direction,
        ...(page.frame && { source: page, focus: page.frame.focus, rect: element?.rect }),
      };
      return;
    }
    trace.steps = [];
    const navigation =
      [LAUNCH, TAP, 'mobile_open_settings'].includes(name) ||
      (name === BACK && ['BACK', 'HOME'].includes(args.button)) ||
      verticalSwipe;
    if (!navigation || (name === TAP && element && !canTap)) trace.disqualified = name;
  }

  report(task, device, revision, args, versionCode, binding) {
    const trace = this.trace(task, device, revision, binding);
    const page = trace?.page;
    if (!mayLearn(task) || this.excluded.has(task) || !safeTitle(args.title))
      return { eligible: false, reason: 'task_or_title_ineligible' };
    if (!page?.settled || page.packageName !== args.packageName)
      return { eligible: false, reason: 'destination_not_observed' };
    if (trace.disqualified)
      return { eligible: false, reason: 'unverified_navigation_action', tool: trace.disqualified };
    if (trace.pending || !trace.steps.length || trace.steps.at(-1).to !== page.key)
      return { eligible: false, reason: 'no_verified_path' };
    if (trace.guideReached && !args.replaceId) return { eligible: false, reason: 'already_reused' };
    const selector = validateSelector(args.target);
    if (selector.exact === false) return { eligible: false, reason: 'destination_ambiguous' };
    const matches = matchingElements(
      page.elements.filter((el) => el.package === page.packageName),
      selector,
    );
    const goal = matches.length === 1 ? locator(matches[0]) : null;
    if (!goal || !findControl(page, goal)) return { eligible: false, reason: 'destination_ambiguous' };
    const route = {
      scope: binding.scope,
      channel: binding.channel,
      packageName: page.packageName,
      title: normalized(args.title),
      steps: structuredClone(trace.steps),
      goal,
      goalPage: page.key,
      ...(trace.imageArrival && { goalWindow: trace.imageArrival.window }),
      versionCode,
    };
    const original = args.replaceId
      ? trace.knownRoutes.find(
          (row) =>
            row.scope === route.scope && row.packageName === route.packageName && row.id === args.replaceId,
        )
      : trace.knownRoutes.find((row) => sameDestination(row, route));
    // The explicit correction draft contains the user's route ID and purpose.
    // A model-provided ID by itself cannot retarget a stored experience.
    if (
      args.replaceId &&
      (!original || !task.prompt?.includes(original.id) || purpose(original.title) !== purpose(route.title))
    )
      return { eligible: false, reason: 'invalid_replacement' };
    trace.candidate = {
      route,
      expected: original && { id: original.id, revision: original.revision },
      related: trace.knownRoutes.filter(
        (row) =>
          row.scope === route.scope &&
          row.packageName === route.packageName &&
          sameGoal(row.goal, route.goal),
      ),
      updates: task.updates?.length || 0,
    };
    return { eligible: true };
  }

  exclude(task) {
    this.excluded.add(task);
  }

  async finish(task, binding, revision, check) {
    const trace = this.traces.get(task);
    const candidate = trace?.candidate;
    if (!candidate) return null;
    const { expected, related, route } = candidate;
    const current = () =>
      this.traces.get(task) === trace &&
      trace.candidate === candidate &&
      mayLearn(task) &&
      !this.excluded.has(task) &&
      trace.revision === revision &&
      this.sameBinding(trace.binding, binding) &&
      trace.page?.key === route.goalPage &&
      candidate.updates === (task.updates?.length || 0) &&
      (!expected || this.isCurrent(binding.scope, expected.id, expected.revision)) &&
      related.every(
        (row) => (expected || row.enabled) && this.isCurrent(binding.scope, row.id, row.revision),
      );
    if (!current()) return null;
    const superseded = Error('App experience learning superseded');
    return this.mutate(
      () => {
        check();
        if (!current()) throw superseded;
      },
      (next) => {
        const prior = expected && next.find((row) => row.scope === binding.scope && row.id === expected.id);
        if (!prior && next.some((row) => sameDestination(row, route))) return null;
        const entry = {
          ...route,
          id: prior?.id || randomUUID(),
          revision: randomUUID(),
          enabled: prior?.enabled ?? true,
          verifiedAt: now(),
          sourceTaskId: task.id,
          // Relearning a suffix from an unfamiliar or changed page should leave
          // the earlier verified entry path available from its own start page.
          variants:
            prior && sameGoal(prior.goal, route.goal)
              ? [prior, ...(prior.variants || [])]
                  .filter((row) => row.steps[0].from !== route.steps[0].from)
                  .map(({ steps, goal, goalPage, goalWindow }) => ({ steps, goal, goalPage, goalWindow }))
              : [],
        };
        if (prior) next[next.indexOf(prior)] = entry;
        else next.push(entry);
        return routeSummary(entry);
      },
    ).catch((error) => {
      if (error === superseded) return null;
      throw error;
    });
  }

  clear(task) {
    this.traces.delete(task);
    this.excluded.delete(task);
  }
}

export function appExperienceNext(row, page, previous) {
  const completed = previous ? previous.completed + 1 : 0;
  if (page?.packageName !== row.packageName || !page.settled) return { status: 'page_changed', completed };
  let choice;
  if (previous) {
    const { route, index } = previous;
    const last = index === route.steps.length - 1;
    const expected = route.steps[index].to;
    if (
      last &&
      (expected === page.key || (route.goalWindow && route.goalWindow === page.frame?.window)) &&
      findControl(page, route.goal)
    )
      return { status: 'reached', completed };
    if (last || (page.key !== expected && !matchesImageSource(route.steps[index + 1]?.imageSource, page)))
      return { status: 'page_changed', completed };
    choice = { route, index: index + 1 };
  } else {
    const routes = [row, ...(row.variants || [])];
    if (routes.some((route) => page.key === route.goalPage && findControl(page, route.goal)))
      return { status: 'reached', completed };
    for (const route of routes) {
      const index = route.steps.findIndex((step) => step.from === page.key);
      if (index < 0) continue;
      choice = { route, index };
      break;
    }
    if (!choice && page.frame) {
      const matches = routes.flatMap((route) =>
        route.steps.flatMap((step, index) =>
          step.target &&
          matchesImageSource(step.imageSource, page) &&
          findControl(page, step.target, { actionable: true })
            ? [{ route, index }]
            : [],
        ),
      );
      if (matches.length === 1) [choice] = matches;
    }
  }
  if (!choice) return { status: 'page_changed', completed };
  const { route, index } = choice;
  const step = route.steps[index];
  const target = step.target ? findControl(page, step.target, { actionable: true }) : null;
  if (
    (step.from !== page.key && !matchesImageSource(step.imageSource, page)) ||
    (step.target && !target) ||
    (step.direction && !canScroll(page))
  )
    return { status: 'page_changed', completed };
  const action = target
    ? { name: TAP, args: { ref: target.ref }, label: label(target) }
    : step.direction
      ? { name: SWIPE, args: { direction: step.direction } }
      : { name: BACK, args: { button: 'BACK' } };
  return {
    status: 'step_ready',
    completed,
    plan: { route, index, completed, action },
  };
}

export function appExperienceUpdatePending(task) {
  return task.updates?.some((update) =>
    ['queued', 'sending', 'submitted', 'unknown', 'interrupted'].includes(update.status),
  );
}
