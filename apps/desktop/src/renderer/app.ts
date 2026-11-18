import { t as tr, setLocale, getLocale } from '../../../../packages/i18n/src/index.mjs';
declare global {
  interface Window {
    kaka: any;
  }
}
export {};
import { screenPoint, dragGesture, wheelGesture } from './lib/phone/gestures.js';
import { PhoneVideo, decodePhoneFrame, type MirrorEvent } from './lib/phone/mirror.js';
import { PhonePointer, type TouchPoint } from './lib/phone/input.js';
import { createPhoneGallery } from './lib/phone/gallery.js';
import { scheduleIntent } from './lib/schedule-intent.js';
import { errorDetail, problemMessage, type ProblemArea } from './lib/feedback.js';
import { useActivityStore } from './state/activity.js';
import { deviceNameFor } from './ui/labels.js';
import { normalizeSettingsSection } from './lib/settings.js';
import { bindHost, useHostStore } from './state/host.js';
import { useWorkbenchStore, automaticSkill, readingPositions, nearLatest } from './state/workbench.js';
import { useUiStore } from './state/ui.js';
import { mountApp } from './app/App.js';
import type { HostApi } from './host/context.js';
import { mountOverlays } from './app/overlays.js';
import { time } from './lib/format.js';
import { flushSync } from 'react-dom';
import { conversationId, currentConversationTask } from '../../../../packages/shared/src/conversations.mjs';
import { onboardingSummary } from '../../../../packages/shared/src/onboarding.mjs';
type State = any;
const api = window.kaka;
bindHost(api);
const mac = api.platform === 'darwin';
if (mac) document.body.classList.add('macos');
const $ = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q);
document.documentElement.lang = setLocale('system', navigator.language);
$('.boot-status')!.textContent = tr('desktop.startingKakabaka');
const ended = (t: any) => ['completed', 'failed', 'canceled', 'interrupted'].includes(t.status);
let S: State,
  page = localStorage.getItem('page') || 'workbench',
  section = normalizeSettingsSection(localStorage.getItem('section') || 'general');
let currentId = localStorage.getItem('task') || '',
  phoneOpen = localStorage.getItem('phone') === 'true',
  sidebarOpen = localStorage.getItem('sidebar') !== 'false';
type ViewRoute = { page: string; section: string; task: string; phone: string | null; key: string };
const viewHistory: ViewRoute[] = [];
let viewIndex = -1;
function rememberView() {
  // Setup is a one-time task, not a place the back button should return to.
  if (page === 'onboarding') return;
  if (viewIndex < 0 && page === 'phone-control') {
    viewHistory.push({ page: 'devices', section, task: currentId, phone: null, key: 'devices::' });
    viewIndex = 0;
  }
  const key = `${page}:${page === 'settings' ? section : ''}:${page === 'workbench' ? conversationId(task()) || '' : page === 'phone-control' ? previewSerial || '' : ''}`;
  const route = { page, section, task: currentId, phone: previewSerial, key };
  if (viewHistory[viewIndex]?.key === key) viewHistory[viewIndex] = route;
  else {
    viewHistory.splice(viewIndex + 1);
    viewHistory.push(route);
    if (viewHistory.length > 100) viewHistory.shift();
    viewIndex = viewHistory.length - 1;
  }
}
let attachedScreen: any = null,
  previewFailures = 0,
  previewNextAt = 0;
let mirror: PhoneVideo | null = null;
let mirrorDeadline: ReturnType<typeof setTimeout> | undefined;
let mirrorIdentity: string | undefined;
const previewing = () => !!previewTimer || mirror?.running === true;
let draft = '',
  draftTimer: any,
  toastTimer: any,
  previewTimer: any,
  previewPaused = false,
  previewBusy = false,
  previewStarting = false,
  previewError = '',
  previewGeneration = 0,
  previewSerial: string | null = localStorage.getItem('phone-control-device'),
  previewFrame: any = null,
  diagnostic: any = null;
const previewVisible = () => page === 'phone-control' || (page === 'workbench' && phoneOpen);
const phoneGallery = createPhoneGallery({
  devices: () => S?.devices || [],
  changed: () => {
    queueMicrotask(() => {
      useUiStore.getState().setUi({
        galleryVersion: useUiStore.getState().galleryVersion + 1,
      });
      if (page === 'devices') render();
    });
  },
});
type DraftSelection = { mode: 'auto' | 'none' | 'selected'; id?: string };
type ConversationDraft = { text: string; skillSelection: DraftSelection };
const conversationDrafts = new Map<string, ConversationDraft>();
const pendingDrafts = new Map<string, ConversationDraft>();
const conversationScreens = new Map<string, any>();
let composerSession = '',
  draftSkill = automaticSkill;
let logQuery = '',
  logComponent = '',
  logPaused = false;
let initialized = false,
  composing: HTMLElement | null = null;
let entryResolved = false;
function resolveEntry() {
  if (entryResolved || !S) return;
  entryResolved = true;
  if (!S.onboardingDone && !S.dataRecovery) page = 'onboarding';
}
const task = (): any => S && currentConversationTask(S.tasks, currentId);
let modelChecking = false;
const active = () =>
  S?.tasks?.find((t: any) => !ended(t) && !['queued', 'waiting_device'].includes(t.status));
async function openActivityTask(id: string) {
  if (!S?.tasks?.some((task: any) => task.id === id)) return false;
  const trigger = rememberFocus();
  let opened = false;
  try {
    opened = await go('workbench', section, id);
  } catch (error) {
    reportProblem(error);
    return false;
  }
  if (!opened) {
    restoreFocus(trigger);
  } else {
    const messages = $('.messages');
    const selected = S.tasks.find((entry: any) => entry.id === id);
    if (messages && selected) {
      if (task()?.id === id && !ended(selected)) messages.scrollTop = messages.scrollHeight;
      else {
        const target =
          $(`.transcript [data-turn-id="${CSS.escape(id)}"] .user-message`) ||
          $(`[data-queued-id="${CSS.escape(id)}"]`);
        target?.scrollIntoView({ block: 'start', inline: 'nearest' });
      }
      readingPositions.set(messages.dataset.conversation!, {
        top: messages.scrollTop,
        follow: nearLatest(messages),
      });
      updateLatestButton();
    }
    $('#draft')?.focus({ preventScroll: true });
  }
  return opened;
}
async function stopActivityTask(id: string) {
  try {
    await controlTurn(id, 'stop', () => call('task.stop', { id }));
  } catch (error) {
    reportProblem(error);
  }
}
async function continueActivityTask(id: string, interventionId: string) {
  try {
    await controlTurn(id, 'continue', () => call('screen.continue', { id, interventionId }));
  } catch (error) {
    reportProblem(error, 'phone');
  }
}
function deviceName(serial = S?.serial) {
  return deviceNameFor(S, serial);
}
const selectedModel = () => S?.models?.find((m: any) => m.id === S.selectedModel);
const imageURL = (screen: any) =>
  screen.data ? `data:${screen.mimeType};base64,${screen.data}` : `kaka-image://screen/${screen.imageId}`;
function toast(text: string) {
  clearTimeout(toastTimer);
  const t = $('#toast')!;
  t.textContent = text;
  t.classList.add('visible');
  toastTimer = setTimeout(() => t.classList.remove('visible'), 4200);
}
function reportProblem(error: unknown, area: ProblemArea = 'general') {
  toast(problemMessage(error, area));
}
async function call(method: string, args = {}) {
  return api.invoke(method, args);
}
function applyTheme() {
  const dark =
    S.settings.theme === 'dark' ||
    (S.settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.body.dataset.theme = dark ? 'dark' : 'light';
  const scale = [125, 150, 200].includes(S.settings.textScale) ? S.settings.textScale : 100;
  document.documentElement.style.setProperty('--text-scale', String(scale / 100));
  document.documentElement.dataset.textScale = String(scale);
  setWindowTheme(dark);
}
let windowTheme = '';
function setWindowTheme(dark: boolean) {
  if (api.platform !== 'win32') return;
  const next = dark ? 'dark' : 'light';
  if (windowTheme === next) return;
  windowTheme = next;
  void api.invoke('window.theme', { theme: next }).catch((error: unknown) => reportProblem(error));
}
function rememberFocus() {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || !element.closest('#app, #window-bar')) return null;
  const activation = element.dataset.testid ? `[data-testid="${CSS.escape(element.dataset.testid)}"]` : '';
  const selector = element.id
    ? `#${CSS.escape(element.id)}`
    : activation
      ? activation + (element.dataset.id ? `[data-id="${CSS.escape(element.dataset.id)}"]` : '')
      : element.matches('.conversation-menu > summary')
        ? '.conversation-menu > summary'
        : '';
  const turn = element.closest<HTMLElement>('[data-turn-id]')?.dataset.turnId;
  const activity = element.closest<HTMLElement>('[data-activity-id]')?.dataset.activityId;
  const activityActions = element.closest('.activity-row-actions') ? '.activity-row-actions ' : '';
  return {
    element,
    selector:
      activity && selector
        ? `[data-activity-id="${CSS.escape(activity)}"] ${activityActions}${selector}`
        : turn && selector
          ? `[data-turn-id="${CSS.escape(turn)}"] ${selector}`
          : selector,
  };
}
function restoreFocus(saved: ReturnType<typeof rememberFocus>) {
  if (!saved) return;
  const target = saved.element.isConnected ? saved.element : saved.selector ? $(saved.selector) : null;
  if (target && !target.matches(':disabled') && target.getClientRects().length)
    target.focus({ preventScroll: true });
}
function updateLatestButton() {
  const messages = $('.messages');
  if (!messages) return;
  useWorkbenchStore.getState().setLatestHidden(nearLatest(messages));
}
function syncUiStore() {
  useUiStore.getState().setUi({
    page,
    section,
    logQuery,
    logComponent,
    logPaused,
    diagnostic,
    sidebarOpen,
    viewBack: viewIndex > 0,
    viewForward: viewIndex < viewHistory.length - 1,
    startupError: '',
  });
}
function syncWorkbenchStore() {
  useWorkbenchStore.setState({
    currentId,
    draft,
    skillSelection: availableDraftSkill(draftSkill),
    attachedScreen,
    sending,
    failedSends: new Map(failedSends),
    queuedEdits: new Map(queuedEdits),
    queuedBusy: new Set(queuedBusy),
    turnControls: new Map(turnControls),
    composerSession,
    composing: draftComposing(),
    modelChecking,
    phoneOpen,
    previewSerial,
    previewFrame,
    previewPaused,
    previewStarting,
    previewError,
    previewing: previewing(),
    video: mirror ? { serial: mirror.serial, running: mirror.running, hasPicture: mirror.hasPicture } : null,
  });
  if (page === 'workbench' || page === 'phone-control') useHostStore.getState().setSnapshot({ ...S });
}
function taskPhoneIds(t: any) {
  return t?.devices?.deviceIds?.length ? t.devices.deviceIds : t?.serial ? [t.serial] : [];
}
function syncLocale() {
  setLocale(S.settings.language || 'system', S.systemLocale || navigator.language);
  document.documentElement.lang = getLocale();
}
function render(preserve = true) {
  if (!S) return;
  if (preserve && (conversationPointer !== null || pointerStart)) {
    deferredConversationRender = true;
    return;
  }
  deferredConversationRender = false;
  const current = task();
  if (switchComposer(conversationId(current) || '')) preserve = false;
  if (current && currentId !== current.id) {
    currentId = current.id;
    localStorage.setItem('task', currentId);
  }
  syncLocale();
  rememberView();
  applyTheme();
  // A React state update can commit before the browser delivers a queued
  // scroll event. Capture the live transcript position first so the
  // conversation layout effect cannot restore a stale follow position.
  const previousMessages = $('.messages');
  if (previousMessages?.dataset.conversation) {
    const selection = document.getSelection();
    const transcriptSelection =
      selection &&
      !selection.isCollapsed &&
      (selection.anchorNode instanceof Element
        ? selection.anchorNode.closest('.transcript [data-message-id]')
        : selection.anchorNode?.parentElement?.closest('.transcript [data-message-id]'));
    readingPositions.set(previousMessages.dataset.conversation, {
      top: previousMessages.scrollTop,
      follow: !transcriptSelection && nearLatest(previousMessages),
    });
  }
  // Render the shell synchronously so code below observes the committed DOM,
  // matching the former imperative shell replacement.
  flushSync(() => {
    syncUiStore();
    syncWorkbenchStore();
  });
  updateComposer();
  positionFloatingMenus();
  if (
    previewVisible() &&
    !document.hidden &&
    !previewing() &&
    !previewStarting &&
    !previewPaused &&
    previewPhoneIds().length
  )
    void resumePreview();
}
function canSteer(t = task(), behavior = S.settings.followUpBehavior) {
  return (
    behavior !== 'queue' &&
    !!t &&
    ((t.id === active()?.id &&
      ((t.status === 'running' &&
        (t.acceptingUpdates === true || ['preparing', 'starting'].includes(t.updatePhase))) ||
        ['starting', 'selecting_devices', 'waiting_human', 'waiting_confirmation', 'waiting_device'].includes(
          t.status,
        ))) ||
      (!!t.coordination && ['queued', 'waiting_device'].includes(t.status)))
  );
}
function waitingInput(t = task()) {
  const turn = active();
  return t && turn?.status === 'waiting_input' && conversationId(turn) === conversationId(t) ? turn : null;
}
const composerModel = (t = task(), reply = waitingInput(t), behavior = S.settings.followUpBehavior) =>
  reply ? reply.model : canSteer(t, behavior) ? t.model : selectedModel();
type PendingSend = {
  id: string;
  sessionId: string;
  turnId?: string;
  text: string;
  screen: any;
  apkId?: string;
};
let sending: PendingSend | null = null;
const failedSends = new Map<string, PendingSend>();
const turnControls = new Map<string, 'stop' | 'continue'>();
const queuedEdits = new Map<string, string>();
const queuedBusy = new Set<string>();
const pendingMessage = () => (sending?.sessionId === composerSession ? sending : null);
const floatingMenuSelector = ':is(details.menu, .phone-tools)';
function positionFloatingMenus() {
  for (const details of document.querySelectorAll<HTMLDetailsElement>(`${floatingMenuSelector}[open]`)) {
    const summary = details.querySelector('summary')!,
      menu = details.querySelector<HTMLElement>('.menu-content')!;
    const anchor = summary.getBoundingClientRect();
    const viewport = details.closest('.page, .messages, .composer-queue')?.getBoundingClientRect();
    if (viewport && (anchor.bottom <= viewport.top || anchor.top >= viewport.bottom)) {
      details.open = false;
      continue;
    }
    const inset = details.matches('.queued-menu, .reply-menu')
      ? 8
      : Math.max(8, $('#window-bar')?.getBoundingClientRect().bottom || 0);
    menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, anchor.right - menu.offsetWidth))}px`;
    const above = anchor.top - menu.offsetHeight - 5,
      below = anchor.bottom + 5;
    menu.style.top = `${above >= inset ? above : Math.max(inset, Math.min(below, innerHeight - menu.offsetHeight - 8))}px`;
  }
}
window.addEventListener('resize', positionFloatingMenus);
const sendModifier = mac ? '⌘' : 'Ctrl';
function sendShortcutHint() {
  const mode = S.settings.sendMode;
  const primary =
    mode === 'modifier' || (mode === 'multiline' && draft.includes('\n'))
      ? tr('desktop.enterSend', { p0: sendModifier })
      : tr('desktop.enterSendShift');
  return canSteer(task(), 'steer')
    ? `${primary} · ${tr('desktop.shiftEnter', { p0: sendModifier, p1: S.settings.followUpBehavior === 'queue' ? tr('desktop.steer') : tr('desktop.queue') })}`
    : primary;
}
let conversationPointer: number | null = null;
let deferredConversationRender = false;
function releaseConversationPointer() {
  conversationPointer = null;
  // Finish the native click or text selection before replacing its DOM.
  if (deferredConversationRender) requestAnimationFrame(() => deferredConversationRender && render());
}
const draftComposing = () => composing?.id === 'draft' && composing.isConnected;
const draftScheduleIntent = () => {
  const intent =
    page === 'workbench' && !waitingInput() && !canSteer() && !attachedScreen && !apkForDraft()
      ? scheduleIntent(draft)
      : null;
  // Keep the existing check-in editor; other future actions use the same
  // conversation tools as messaging channels instead of a check-in-only form.
  return intent === 'list' || !intent || !intent.prompt.trim() || /签到|check[ -]?in/i.test(intent.prompt)
    ? intent
    : null;
};
function sendBlocked(behavior = S.settings.followUpBehavior) {
  const model = composerModel(task(), waitingInput(), behavior);
  const current = task();
  if (draftScheduleIntent()) return !!sending || draftComposing() || !!S.hostDisconnected;
  return (
    !!sending ||
    draftComposing() ||
    S.hostDisconnected ||
    current?.status === 'stopping' ||
    turnControls.has(current?.id) ||
    !draft.trim() ||
    !model ||
    attachedScreen?.expired === true ||
    (!!attachedScreen && model.vision === false)
  );
}
function updateComposer() {
  const area = $('#draft') as HTMLTextAreaElement | null;
  const send = $('#send-task') as HTMLButtonElement | null;
  if (!area || !send) return;
  const pending = pendingMessage();
  const waitingForSession = !!pending && !task();
  const draftLength = waitingForSession ? 0 : draft.length;
  area.readOnly = waitingForSession;
  if (waitingForSession && area.value) area.value = '';
  const resume = $('.composer-continue') as HTMLButtonElement | null;
  if (resume) resume.hidden = !!pending || !!draft.trim() || draftComposing();
  send.disabled = sendBlocked();
  send.hidden =
    (!!resume && !resume.hidden) ||
    (!!$('.composer-stop') &&
      (!!pending || (!draft.trim() && !draftComposing()) || task()?.status === 'stopping'));
  send.title = sendShortcutHint();
  area.setAttribute('aria-invalid', 'false');
  const count = $('#draft-count')!;
  count.textContent = draftLength.toLocaleString();
  count.hidden = true;
  const warning = $('#draft-limit')!;
  warning.textContent = '';
  warning.hidden = true;
  const note = $('.composer-note')!;
  note.hidden = count.hidden && !note.querySelector('.composer-reason')?.textContent?.trim();
}
function availableDraftSkill(selection = automaticSkill): DraftSelection {
  return selection.mode !== 'selected' ||
    S.skills?.items?.some((item: any) => item.id === selection.id && item.enabled)
    ? selection
    : automaticSkill;
}
function flushDrafts() {
  clearTimeout(draftTimer);
  const saves: Promise<boolean>[] = [];
  for (const [sessionId, saved] of pendingDrafts) {
    saves.push(
      call('draft.save', {
        sessionId,
        text: saved.text,
        skillSelection: availableDraftSkill(saved.skillSelection),
      })
        .then(() => {
          if (pendingDrafts.get(sessionId) === saved) pendingDrafts.delete(sessionId);
          return true;
        })
        .catch(() => false),
    );
  }
  return Promise.all(saves).then((results) => results.every(Boolean) && pendingDrafts.size === 0);
}
function consumeComposerDraft(text: string) {
  if (draft !== text) return;
  draft = '';
  const editor = $<HTMLTextAreaElement>('#draft');
  if (editor) editor.value = '';
  saveDraftSoon();
}
function saveDraftSoon() {
  const entry = { text: draft, skillSelection: draftSkill };
  conversationDrafts.set(composerSession, entry);
  pendingDrafts.set(composerSession, entry);
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDrafts, 350);
}
function loadComposer(sessionId: string) {
  composerSession = sessionId;
  const saved = conversationDrafts.get(sessionId);
  draft = saved?.text || '';
  draftSkill = availableDraftSkill(saved?.skillSelection);
  attachedScreen = conversationScreens.get(sessionId) || null;
}
function switchComposer(sessionId: string) {
  if (sessionId === composerSession) return false;
  flushDrafts();
  loadComposer(sessionId);
  return true;
}
function initializeComposer() {
  conversationDrafts.clear();
  pendingDrafts.clear();
  const sessionId = conversationId(task()) || '';
  for (const [id, entry] of Object.entries(S.conversationDrafts || {})) {
    const saved = entry as ConversationDraft;
    if (typeof saved?.text === 'string') conversationDrafts.set(id, saved);
  }
  const legacy =
    !S.conversationDrafts && (S.draft || S.draftSkill?.mode === 'selected' || S.draftSkill?.mode === 'none');
  if (legacy)
    conversationDrafts.set(sessionId, {
      text: S.draft || '',
      skillSelection: S.draftSkill || automaticSkill,
    });
  loadComposer(sessionId);
  if (legacy) {
    saveDraftSoon();
    flushDrafts();
  }
}
const appSetupSkill = () =>
  S.skills?.items?.find((item: any) => item.builtin && item.slug === 'install-app' && item.enabled);
const apkForDraft = (sessionId = composerSession) => S.draftApks?.[sessionId];

async function removeDraftApk(sessionId: string) {
  const apk = apkForDraft(sessionId);
  if (!apk) return;
  await call('draft.removeApk', { id: apk.id, sessionId });
  if (apkForDraft(sessionId)?.id === apk.id) delete S.draftApks[sessionId];
}

function previewPhoneIds(): string[] {
  const bound = S.manual && active() ? taskPhoneIds(active()) : null;
  return S.devices
    .filter((phone: any) => phone.state === 'device' && (!bound || bound.includes(phone.serial)))
    .map((phone: any) => phone.serial);
}
function viewedSerial(ids = previewPhoneIds()): string | null {
  const preferred = S.manual ? S.serial : previewSerial || S.serial;
  return ids.includes(preferred) ? preferred : ids[0] || null;
}
function viewedScreen() {
  return previewFrame?.serial === viewedSerial() ? previewFrame : null;
}
const freshFrame = (screen: any) => Date.now() - Date.parse(screen.capturedAt) < 15000;
const frameCaption = (screen: any) =>
  `${freshFrame(screen) && !previewPaused ? tr('desktop.recentScreen') : tr('desktop.earlierScreen')} · ${time(screen.capturedAt)}`;
const frameDescription = (screen: any) =>
  tr('desktop.capturedAt', {
    p0: deviceName(screen.serial),
    p1: time(screen.capturedAt, true),
  });
function updatePreviewFrame(screen: any) {
  const image = $('#phone-image') as HTMLImageElement | null;
  const caption = $('.phone-caption');
  if (!image || !caption || previewStarting) return false;
  const url = imageURL(screen);
  if (image.getAttribute('src') !== url) image.src = url;
  image.alt = frameDescription(screen);
  image.dataset.capturedAt = screen.capturedAt;
  image.classList.toggle('manual-cursor', S.manual && freshFrame(screen) && !previewPaused);
  caption.textContent = frameCaption(screen);
  return true;
}
function viewedVideo() {
  return mirror && mirror.serial === viewedSerial() && mirror.hasPicture ? mirror : null;
}
function fitPhone(width: number, height: number) {
  if (width > 0 && height > 0)
    $('.phone-device-frame')?.style.setProperty('--screen-ratio', String(width / height));
}
function phoneAgentOwned(serial: string | null) {
  return !!serial && !S.manual && !!active() && taskPhoneIds(active()).includes(serial);
}
function confirm(
  title: string,
  message: string,
  label = tr('desktop.confirm'),
  danger = false,
): Promise<boolean> {
  return useUiStore.getState().askConfirm(title, message, label, danger);
}
async function help(kind = 'all') {
  await go('settings', 'help');
  if (page !== 'settings' || section !== 'help') return;
  const target = kind === 'all' ? $('#help-search') : $(`#help-topic-${kind}`);
  target?.focus();
  target?.scrollIntoView({ block: 'nearest' });
}
async function go(
  next: string,
  nextSection = section,
  nextTask?: string,
  historyIndex?: number,
): Promise<boolean> {
  nextSection = normalizeSettingsSection(nextSection);
  const request = ++navigationRequest;
  if (page === 'settings' && (page !== next || section !== nextSection)) {
    try {
      await settingsSaves.get(section)?.();
    } catch {
      toast(tr('desktop.settingsDraftKept'));
    }
    if (request !== navigationRequest) return false;
  }
  page = next;
  section = nextSection;
  if (!previewVisible()) stopPreview();
  if (nextTask !== undefined) {
    currentId = nextTask;
    if (currentId) localStorage.setItem('task', currentId);
    else localStorage.removeItem('task');
  }
  switchComposer(conversationId(task()) || '');
  if (historyIndex !== undefined) viewIndex = historyIndex;
  localStorage.setItem('page', page);
  localStorage.setItem('section', section);
  render(false);
  return true;
}
let navigationRequest = 0;
const settingsSaves = new Map<string, () => Promise<void>>();
async function manualButton(button: string) {
  await cancelLivePointer();
  const frame = manualFrame();
  if (frame.mirrorId) return liveInput(frame, { type: 'key', button });
  const { serial } = frame;
  await call('screen.manual', { name: 'mobile_press_button', arguments: { button }, serial });
  await refreshSnapshot();
}
const refreshSnapshot = () => (mirror?.running ? undefined : capture());
async function capture() {
  const serial = viewedSerial();
  if (!serial) throw new Error(tr('common.connectPhoneFirst'));
  if (!S.manual) previewSerial = serial;
  const generation = previewGeneration;
  const screen = await call('screen.preview', {
    serial,
    autoUnlock: previewVisible() && !document.hidden,
  });
  if (generation !== previewGeneration || serial !== viewedSerial()) return;
  previewFrame = screen;
  phoneGallery.screen(screen);
  if (!updatePreviewFrame(screen)) render();
}
function stopPreview() {
  previewGeneration++;
  stopMirror();
  previewFrame = null;
  clearInterval(previewTimer);
  previewTimer = null;
  previewStarting = false;
  previewPaused = false;
  previewError = '';
}
function stopMirror(keepPicture = false) {
  void cancelLivePointer();
  wheelPending = null;
  clearTimeout(mirrorDeadline);
  const current = mirror;
  if (current?.hasPicture) phoneGallery.video(current.serial, current.canvas, mirrorIdentity);
  if (current?.running) {
    current.close();
    void call('screen.mirror.stop', { id: current.id }).catch(() => {});
  }
  if (!keepPicture) mirror = null;
}
async function fallbackFromMirror(session: PhoneVideo) {
  if (mirror !== session || !session.running) return;
  stopMirror();
  previewStarting = false;
  if (previewVisible() && !document.hidden && !previewPaused) await resumePreview(true);
}
async function resumePreview(snapshots = false) {
  if (previewStarting) return;
  clearInterval(previewTimer);
  previewTimer = null;
  stopMirror();
  const generation = ++previewGeneration;
  previewStarting = true;
  previewPaused = false;
  previewError = '';
  const serial = viewedSerial();
  if (!snapshots && serial && typeof VideoDecoder === 'function' && typeof api.onMirror === 'function') {
    mirrorIdentity = S.devices.find((phone: any) => phone.serial === serial)?.identity;
    const session = new PhoneVideo(
      serial,
      () => {
        if (session.hasPicture) {
          clearTimeout(mirrorDeadline);
          previewStarting = false;
        }
        render();
      },
      () => void fallbackFromMirror(session),
    );
    mirror = session;
    render();
    mirrorDeadline = setTimeout(
      () => void fallbackFromMirror(session),
      S.deviceStatus?.controlConnected ? 6500 : 2600,
    );
    try {
      await call('screen.mirror.start', { serial, id: session.id });
    } catch {
      await fallbackFromMirror(session);
    }
    return;
  }
  render();
  try {
    await capture();
    if (generation === previewGeneration && previewVisible()) startPreview();
  } catch (error: any) {
    if (generation === previewGeneration) {
      previewPaused = true;
      previewError = errorDetail(error) || tr('desktop.cannotReadScreen');
    }
  } finally {
    if (generation === previewGeneration) {
      previewStarting = false;
      render();
    }
  }
}
function startPreview() {
  previewError = '';
  previewPaused = false;
  previewFailures = 0;
  previewNextAt = 0;
  const generation = previewGeneration;
  if (!previewTimer)
    previewTimer = setInterval(async () => {
      if (
        previewPaused ||
        previewBusy ||
        document.hidden ||
        pointerStart ||
        pendingTap ||
        !viewedSerial() ||
        !previewVisible() ||
        Date.now() < previewNextAt
      )
        return;
      previewBusy = true;
      try {
        await capture();
        if (generation !== previewGeneration) return;
        if (previewFailures) {
          previewFailures = 0;
          render();
        }
      } catch (error: any) {
        if (generation !== previewGeneration) return;
        previewFailures++;
        previewNextAt = Date.now() + Math.min(15000, 1500 * 2 ** previewFailures);
        if (previewFailures >= 3) {
          previewPaused = true;
          previewError = errorDetail(error) || tr('desktop.cannotReadScreen');
        }
        render();
      } finally {
        previewBusy = false;
      }
    }, 1500);
}
async function controlTurn(id: string, action: 'stop' | 'continue', run: () => Promise<unknown>) {
  if (turnControls.has(id)) return;
  turnControls.set(id, action);
  useActivityStore.getState().setBusy(id, action);
  render();
  try {
    await run();
    const previous = S;
    const latest = await call('state').catch(() => null);
    if (S === previous && latest?.tasks) S = { ...S, ...latest };
  } finally {
    turnControls.delete(id);
    useActivityStore.getState().setBusy(id, null);
    render();
  }
}
function taskFor(id: string) {
  return S.tasks.find((entry: any) => entry.id === id);
}

async function chooseApkAction() {
  const sessionId = composerSession;
  const skill = appSetupSkill();
  if (!skill) return;
  const apk = await call('app.chooseApk', { sessionId });
  if (!apk) return;
  S.draftApks = { ...S.draftApks, [sessionId]: apk };
  if (composerSession === sessionId) {
    if (!draft.trim()) draft = tr('desktop.installApk2');
    draftSkill = { mode: 'selected', id: skill.id };
    saveDraftSoon();
    flushDrafts();
  }
  render(false);
}

async function reviewAppPermissionAction(taskId: string, permissionName: string) {
  const target = taskFor(taskId);
  const report = target?.appSetup?.permissions;
  const permission = report?.permissions.find((item: any) => item.name === permissionName);
  const skill = appSetupSkill();
  const sessionId = composerSession;
  if (!permission || !skill) return;
  if (
    draft.trim() &&
    !(await confirm(tr('desktop.replaceDraft'), tr('desktop.replaceCurrentDraft'), tr('desktop.replace')))
  )
    return;
  if (composerSession !== sessionId) return;
  await removeDraftApk(sessionId);
  if (composerSession !== sessionId) return;
  draft = tr('desktop.helpSet', {
    p0: deviceName(target.serial),
    p1: report.packageName,
    p2: permission.name,
  });
  draftSkill = { mode: 'selected', id: skill.id };
  saveDraftSoon();
  flushDrafts();
  render(false);
  $('#draft')?.focus();
}

async function attachScreenAction() {
  const sessionId = composerSession;
  const next = await call('screen.context', { serial: phoneOpen ? viewedSerial() : S.serial });
  const previous = conversationScreens.get(sessionId);
  conversationScreens.set(sessionId, next);
  if (composerSession === sessionId) attachedScreen = next;
  if (previous) void call('screen.context.release', { id: previous.id }).catch(() => {});
  render();
}

async function removeAttachmentAction() {
  const sessionId = composerSession;
  const screen = attachedScreen;
  conversationScreens.delete(sessionId);
  attachedScreen = null;
  if (screen) void call('screen.context.release', { id: screen.id }).catch(() => {});
  render();
}

function previewAttachmentAction() {
  if (!attachedScreen) return;
  useUiStore.getState().setUi({
    dialog: { type: 'contextImage', screen: attachedScreen, variant: 'attachment' },
  });
}

async function sendMessage(
  alternate = false,
  selection?: [number, number, 'forward' | 'backward' | 'none' | null],
) {
  const action = alternate ? 'sendAlternate' : 'send';
  const behavior =
    action === 'sendAlternate'
      ? S.settings.followUpBehavior === 'queue'
        ? 'steer'
        : 'queue'
      : S.settings.followUpBehavior;
  if (sendBlocked(behavior)) return;
  const schedule = draftScheduleIntent();
  if (schedule === 'list') {
    consumeComposerDraft(draft);
    return go('schedules');
  }
  if (schedule) return useUiStore.getState().setUi({ scheduleDraft: { draft: schedule, original: draft } });
  if (!(await ensureDataSharing())) return;
  const reply = waitingInput();
  const steering = canSteer(task(), behavior);
  const editor = $('#draft') as HTMLTextAreaElement | null;
  const text = draft;
  const screen = attachedScreen;
  const sessionId = composerSession;
  const turnId = reply?.id || (steering ? task().id : undefined);
  const apkId = turnId ? undefined : apkForDraft(sessionId)?.id;
  const failedSend = [...failedSends.values()].find(
    (message) =>
      message.sessionId === sessionId &&
      message.turnId === turnId &&
      message.text === text.trim() &&
      message.screen === screen &&
      message.apkId === apkId,
  );
  const requestId = failedSend?.id || crypto.randomUUID();
  const selectionRange =
    selection ??
    ([editor?.selectionStart ?? 0, editor?.selectionEnd ?? 0, editor?.selectionDirection ?? null] as [
      number,
      number,
      'forward' | 'backward' | 'none' | null,
    ]);
  const savedDraft = conversationDrafts.get(sessionId);
  const unsaved = pendingDrafts.get(sessionId);
  const markExpired = () => {
    screen.expired = true;
    toast(tr('desktop.phoneImageExpired'));
  };
  if (screen && Date.now() - Date.parse(screen.capturedAt) >= 300000) {
    markExpired();
    return render();
  }
  let acceptedSession = sessionId;
  const outgoing = { id: requestId, sessionId, turnId, text: text.trim(), screen, apkId };
  sending = outgoing;
  draft = '';
  const clearedDraft = { text: '', skillSelection: draftSkill };
  conversationDrafts.set(sessionId, clearedDraft);
  pendingDrafts.set(sessionId, clearedDraft);
  if (screen) conversationScreens.delete(sessionId);
  attachedScreen = null;
  render();
  const field = $('#draft');
  field?.focus({ preventScroll: true });
  const messages = $('.messages');
  if (messages) {
    messages.scrollTop = messages.scrollHeight;
    updateLatestButton();
  }
  try {
    if (reply) {
      await call('task.answer', {
        id: reply.id,
        interventionId: reply.intervention?.id,
        answer: text,
        contextId: screen?.id,
        requestId,
        preserveDraft: true,
      });
    } else if (steering) {
      const update = await call('task.steer', {
        id: turnId,
        text,
        contextId: screen?.id,
        requestId,
        preserveDraft: true,
      });
      if (
        !['submitted', 'read', 'responded'].includes(update.status) &&
        !(update.status === 'queued' && update.coordination)
      )
        throw new Error(tr('desktop.deliveryStatusMessage'));
      const current = S.tasks.find((turn: any) => turn.id === turnId);
      if (current && !current.updates?.some((u: any) => u.id === update.id))
        (current.updates ||= []).push(update);
    } else {
      const result = await call('task.submit', {
        prompt: text,
        executionIntent:
          behavior === 'queue' && active() && conversationId(active()) === sessionId ? 'queued' : undefined,
        requestId,
        sessionId: sessionId || undefined,
        contextId: screen?.id,
        skillSelection: availableDraftSkill(draftSkill),
        apkId,
        preserveDraft: true,
      }).catch((error: unknown) => {
        const accepted = S.tasks.find((turn: any) => turn.id === requestId);
        if (accepted) return accepted;
        throw error;
      });
      if (!S.tasks.some((turn: any) => turn.id === result.id)) S.tasks = [result, ...S.tasks];
      if (apkId && apkForDraft(sessionId)?.id === apkId) delete S.draftApks[sessionId];
      if (composerSession === sessionId) {
        currentId = result.id;
        acceptedSession = conversationId(result) || sessionId;
        if (messages && acceptedSession !== sessionId)
          readingPositions.set(acceptedSession, {
            top: messages.scrollTop,
            follow: nearLatest(messages),
          });
        localStorage.setItem('task', currentId);
      }
    }
    failedSends.delete(requestId);
    if (conversationDrafts.get(sessionId) === savedDraft) conversationDrafts.delete(sessionId);
    if (conversationScreens.get(sessionId) === screen) conversationScreens.delete(sessionId);
    if (composerSession === sessionId && acceptedSession !== sessionId) {
      loadComposer(acceptedSession);
      const currentField = $('#draft') as HTMLTextAreaElement | null;
      if (currentField) currentField.value = draft;
    }
  } catch (error) {
    if (
      !S.tasks.some(
        (turn: any) =>
          turn.id === requestId || turn.updates?.some((update: any) => update.requestId === requestId),
      )
    )
      failedSends.set(requestId, outgoing);
    if (!conversationDrafts.get(sessionId)?.text) {
      const restored = unsaved || savedDraft || { text, skillSelection: draftSkill };
      conversationDrafts.set(sessionId, restored);
      pendingDrafts.set(sessionId, restored);
      if (screen) conversationScreens.set(sessionId, screen);
      if (composerSession === sessionId) loadComposer(sessionId);
    }
    if (screen && errorDetail(error).includes(tr('common.screenExpiredCapture'))) {
      markExpired();
      return;
    }
    throw error;
  } finally {
    sending = null;
    const editorNow = $('#draft') as HTMLTextAreaElement | null;
    const keepFocus = editorNow === field && document.activeElement === field;
    if (editorNow && composerSession === sessionId && !draftComposing() && editorNow.value !== draft)
      editorNow.value = draft;
    flushDrafts();
    render();
    if (keepFocus) {
      const next = $('#draft') as HTMLTextAreaElement | null;
      next?.focus({ preventScroll: true });
      if (draft === text)
        next?.setSelectionRange(selectionRange[0], selectionRange[1], selectionRange[2] ?? undefined);
    }
  }
}

async function queuedAction(action: string, id: string) {
  if (queuedBusy.has(id)) return;
  const queued = S.tasks.find((entry: any) => entry.id === id);
  if (!queued || queued.status !== 'queued') throw new Error(tr('common.messageHasStarted'));
  $('#queued-edit-' + CSS.escape(id))
    ?.closest<HTMLDetailsElement>('.queued-menu')
    ?.removeAttribute('open');
  queuedBusy.add(id);
  render();
  try {
    if (action === 'queued:edit') {
      queuedEdits.set(id, queued.prompt);
      await call('task.queued.editing', { id, editing: true });
    } else if (action === 'queued:cancel') {
      await call('task.queued.editing', { id, editing: false });
      queuedEdits.delete(id);
    } else if (action === 'queued:save') {
      await call('task.queued.edit', { id, text: queuedEdits.get(id) ?? queued.prompt });
      queuedEdits.delete(id);
    } else if (action === 'queued:remove') {
      await call('task.queued.remove', { id });
      queuedEdits.delete(id);
    } else if (action === 'queued:steer') {
      const receipt = await call('task.queued.steer', { id });
      if (receipt.update?.status === 'unknown') throw new Error(tr('desktop.deliveryStatusMessage'));
    } else await call('task.queued.move', { id, direction: action === 'queued:up' ? 'up' : 'down' });
  } catch (error) {
    if (action === 'queued:edit') queuedEdits.delete(id);
    throw error;
  } finally {
    try {
      S = await call('state');
    } finally {
      queuedBusy.delete(id);
      render();
    }
  }
  if (action === 'queued:edit') {
    const editor = document.getElementById(`queued-edit-${id}`) as HTMLTextAreaElement | null;
    editor?.focus({ preventScroll: true });
    editor?.setSelectionRange(editor.value.length, editor.value.length);
  }
}

async function takeoverAction(standalone: boolean) {
  const task = active();
  const ids = task ? taskPhoneIds(task) : previewPhoneIds();
  const viewed = viewedSerial();
  const target = viewed && ids.includes(viewed) ? viewed : ids[0];
  if (!target) throw new Error(tr('common.connectPhoneFirst'));
  S = await call('screen.takeover', { serial: target });
  if (!mirror?.running || mirror.serial !== viewedSerial()) stopPreview();
  if (!standalone) {
    phoneOpen = true;
    localStorage.setItem('phone', 'true');
  }
  return go(standalone ? 'phone-control' : 'workbench');
}

async function retryAction(id: string) {
  const previous = taskFor(id);
  if (!previous) return;
  if (
    draft.trim() &&
    !(await confirm(tr('desktop.replaceDraft'), tr('desktop.replaceDraftMessage'), tr('desktop.replace')))
  )
    return;
  await go('workbench', section, previous.id);
  const editor = $('#draft') as HTMLTextAreaElement | null;
  if (!editor || composerSession !== conversationId(previous)) return;
  draft = editor.value = previous.prompt;
  saveDraftSoon();
  flushDrafts();
  updateComposer();
  editor.focus();
}

function openExportAction(id: string) {
  const target = taskFor(id);
  if (!target) return toast(tr('desktop.openConversationFirst'));
  useUiStore.getState().setUi({ dialog: { type: 'export', taskId: id } });
}

function openDeliveryAction(id: string) {
  if (!taskFor(id)) return;
  useUiStore.getState().setUi({ dialog: { type: 'delivery', taskId: id } });
}

function openAttachmentAction(taskId: string, attachmentId: string) {
  useUiStore.getState().setUi({ dialog: { type: 'attachment', taskId, attachmentId } });
}

function viewContextAction(taskId: string, updateId?: string) {
  const target = taskFor(taskId);
  const screen = updateId
    ? target?.updates?.find((update: any) => update.id === updateId)?.contextScreen
    : target?.contextScreen;
  if (!screen) return;
  useUiStore.getState().setUi({
    dialog: { type: 'contextImage', screen, variant: 'context', taskId, updateId },
  });
}

function openScreenshotAction(taskId: string, index: number) {
  const target = taskFor(taskId);
  const screen = target?.screenshots?.[index];
  if (!target || !screen) return;
  useUiStore.getState().setUi({ dialog: { type: 'image', taskId, index } });
}

async function exampleAction(prompt: string) {
  if (
    draft.trim() &&
    !(await confirm(
      tr('desktop.replaceDraft'),
      tr('desktop.replaceCurrentDraftExample'),
      tr('desktop.replace'),
    ))
  )
    return;
  draft = prompt || tr('desktop.openSettingsCheck');
  saveDraftSoon();
  flushDrafts();
  render(false);
  $('#draft')?.focus();
}

async function checkReadyModelAction() {
  const model = selectedModel();
  if (modelChecking || !model) return;
  modelChecking = true;
  render();
  try {
    const result = await call('model.checkSaved', { id: model.id });
    toast(result.verified ? tr('desktop.modelPassedCheck') : tr('desktop.modelPassCheck'));
  } catch (error) {
    reportProblem(error);
  } finally {
    modelChecking = false;
    render();
  }
}

async function setPhoneDevice(serial: string) {
  stopPreview();
  if (S.manual) S = await call('device.focus', { serial });
  else previewSerial = serial;
  if (page === 'phone-control') localStorage.setItem('phone-control-device', serial);
  if (previewVisible()) await resumePreview();
  else {
    syncWorkbenchStore();
    render();
  }
}

async function phoneSaveScreen() {
  const video = viewedVideo();
  const preview = video?.running
    ? await call('screen.preview', { serial: video.serial })
    : video
      ? {
          serial: video.serial,
          mimeType: 'image/png',
          capturedAt: new Date().toISOString(),
          data: video.canvas.toDataURL('image/png').split(',')[1],
        }
      : viewedScreen();
  if (!preview) throw new Error(tr('common.screenSave'));
  await call('app.saveImage', { preview });
}

function phoneMediaMounted(media: { image?: HTMLImageElement | null; surface?: HTMLElement | null }) {
  const video = viewedVideo();
  if (video && media.surface) {
    video.canvas.setAttribute('aria-label', tr('desktop.livePhoneVideo'));
    video.canvas.classList.toggle('manual-cursor', S.manual && !previewPaused && !!video.format?.inputWidth);
    if (video.canvas.parentElement !== media.surface) media.surface.replaceChildren(video.canvas);
    fitPhone(video.canvas.width, video.canvas.height);
  } else if (media.image) {
    fitPhone(media.image.naturalWidth, media.image.naturalHeight);
  }
}

function openPhoneApps(serial: string | null | undefined) {
  const target = serial || viewedSerial();
  if (!target) return;
  useUiStore.getState().setUi({ dialog: { type: 'phoneApps', serial: target } });
}

async function launchPhoneApp(serial: string | null | undefined, packageName: string) {
  const target = serial || S.serial;
  await call('screen.manual', {
    name: 'mobile_launch_app',
    arguments: { packageName },
    serial: target,
  });
  useUiStore.getState().setUi({ dialog: null });
  return refreshSnapshot();
}

async function submitPhoneText(serial: string | null | undefined, text: string) {
  await call('screen.manual', {
    name: 'mobile_type_keys',
    arguments: { text, submit: false },
    serial,
  });
  useUiStore.getState().setUi({ dialog: null });
  return refreshSnapshot();
}

async function recoverHostAction() {
  const startupError = useUiStore.getState().startupError;
  if (startupError) useUiStore.getState().setUi({ startupError: '' });
  try {
    return await call('app.recoverHost');
  } catch (error) {
    if (startupError) useUiStore.getState().setUi({ startupError });
    throw error;
  }
}
document.addEventListener(
  'scroll',
  (event) => {
    if (event.target === $('.messages')) updateLatestButton();
    if (event.target instanceof Element && event.target.matches('.composer-queue, .page, .messages'))
      positionFloatingMenus();
  },
  true,
);
document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const actionMenu = target.closest(`${floatingMenuSelector} button`)?.closest(floatingMenuSelector);
  for (const menu of document.querySelectorAll<HTMLDetailsElement>(`${floatingMenuSelector}[open]`)) {
    if (menu === actionMenu && menu.contains(document.activeElement))
      menu.querySelector('summary')?.focus({ preventScroll: true });
    if (menu === actionMenu || !menu.contains(target)) menu.open = false;
  }
});
window.addEventListener('beforeunload', () => {
  if (mirror?.hasPicture) phoneGallery.video(mirror.serial, mirror.canvas, mirrorIdentity);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
  const menus = document.querySelectorAll<HTMLDetailsElement>(`${floatingMenuSelector}[open]`);
  for (const menu of menus) {
    menu.open = false;
    menu.querySelector('summary')?.focus({ preventScroll: true });
  }
  if (menus.length) event.preventDefault();
});
document.addEventListener(
  'toggle',
  (event) => {
    if ((event.target as HTMLElement).matches?.(floatingMenuSelector))
      requestAnimationFrame(positionFloatingMenus);
  },
  true,
);
let pointerStart: any = null,
  pointerFinished: Promise<unknown> = Promise.resolve(),
  pendingTap: any = null,
  wheelPending: any = null,
  wheelBusy = false,
  wheelTimer: any = null;
let wheelAnimation: number | undefined;
function manualFrame() {
  const video = viewedVideo();
  const image = $<HTMLImageElement>('#phone-image');
  const screen = viewedScreen();
  const surface = video?.canvas || image;
  const width = video ? video.format?.width : image?.naturalWidth;
  const height = video ? video.format?.height : image?.naturalHeight;
  if (
    !surface ||
    !width ||
    !height ||
    document.hidden ||
    !previewVisible() ||
    !S.manual ||
    previewPaused ||
    previewStarting ||
    (mirror?.running
      ? !video || video.serial !== S.serial
      : !screen || screen.serial !== S.serial || !freshFrame(screen))
  )
    throw new Error(tr('common.refreshManualControl'));
  return {
    serial: S.serial,
    mirrorId: video?.id,
    width,
    height,
    rect: surface.getBoundingClientRect(),
    at: Date.now(),
  };
}
const normalizedPoint = (point: TouchPoint, frame: any) => ({
  x: point.x / frame.width,
  y: point.y / frame.height,
});
function liveInput(frame: any, input: any) {
  const now = manualFrame();
  if (
    now.serial !== frame.serial ||
    now.mirrorId !== frame.mirrorId ||
    now.width !== frame.width ||
    now.height !== frame.height
  )
    throw new Error(tr('common.phoneOrientationChanged'));
  return call('screen.input', {
    ...input,
    serial: frame.serial,
    id: frame.mirrorId,
    width: frame.width,
    height: frame.height,
  });
}
function cancelLivePointer() {
  const start = pointerStart;
  pointerStart = null;
  if (start?.live) pointerFinished = start.live.cancel();
  return pointerFinished;
}
async function dispatchGesture(command: any, frame: any) {
  const now = manualFrame();
  if (now.serial !== frame.serial || now.width !== frame.width || now.height !== frame.height)
    throw new Error(tr('common.phoneOrientationChanged'));
  await call('screen.manual', { ...command, serial: frame.serial });
  await refreshSnapshot();
}
const onPhonePicture = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.id === 'phone-image' || target.id === 'phone-video');
function phonePointerDown(event: PointerEvent) {
  if (!onPhonePicture(event.target) || event.button !== 0 || !S.manual || pointerStart) return;
  try {
    const frame = manualFrame();
    pointerStart = {
      ...frame,
      id: event.pointerId,
      point: screenPoint(event.clientX, event.clientY, frame.rect, frame.width, frame.height),
    };
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    if (frame.mirrorId) {
      const ready = pointerFinished;
      const gesture = crypto.randomUUID();
      const live = new PhonePointer(
        (action, point) =>
          ready.then(() => {
            const input = { type: 'touch', action, gesture, ...point };
            if (action === 'cancel')
              return call('screen.input', {
                ...input,
                serial: frame.serial,
                id: frame.mirrorId,
                width: frame.width,
                height: frame.height,
              }).catch(() => {});
            return liveInput(frame, input);
          }),
        (error) => {
          if (pointerStart?.live === live) pointerStart = null;
          reportProblem(error, 'phone');
        },
      );
      pointerStart.live = live;
      live.down(normalizedPoint(pointerStart.point, frame));
    }
  } catch (error: any) {
    reportProblem(error, 'phone');
  }
}
document.addEventListener('pointerdown', (event) => {
  const target = event.target as Element;
  if (
    event.button === 0 &&
    // Incoming snapshots must preserve the DOM target of every native click,
    // including navigation and history controls outside the composer.
    (target.closest('button:not(:disabled), summary, a') ||
      (target.closest('.transcript') && !target.closest('button, summary, input, textarea, select')))
  )
    conversationPointer = event.pointerId;
});
function cancelPointer(event: PointerEvent) {
  if (conversationPointer === event.pointerId) releaseConversationPointer();
  if (pointerStart?.id === event.pointerId) {
    void cancelLivePointer();
    releaseConversationPointer();
  }
}
document.addEventListener('pointercancel', cancelPointer);
document.addEventListener('lostpointercapture', cancelPointer);
window.addEventListener('blur', () => {
  void cancelLivePointer();
  wheelPending = null;
  releaseConversationPointer();
});
document.documentElement.addEventListener('pointerleave', releaseConversationPointer);
document.addEventListener('pointermove', (event) => {
  const start = pointerStart;
  if (start?.id !== event.pointerId || !start.live) return;
  start.live.move(
    normalizedPoint(screenPoint(event.clientX, event.clientY, start.rect, start.width, start.height), start),
  );
});
document.addEventListener('pointerup', async (event) => {
  if (conversationPointer === event.pointerId) releaseConversationPointer();
  const start = pointerStart;
  if (!start || start.id !== event.pointerId) return;
  pointerStart = null;
  releaseConversationPointer();
  try {
    const frame = manualFrame();
    if (frame.serial !== start.serial || frame.width !== start.width || frame.height !== start.height)
      throw Error(tr('common.phoneOrientationChanged'));
    const point = screenPoint(event.clientX, event.clientY, frame.rect, frame.width, frame.height);
    if (start.live) {
      pointerFinished = start.live.up(normalizedPoint(point, frame));
      await pointerFinished;
      return;
    }
    const command = dragGesture(
      start.point,
      point,
      Date.now() - start.at,
      Math.max(18, (frame.width / frame.rect.width) * 6),
    );
    if (command.name === 'mobile_click_on_screen_at_coordinates' && !viewedVideo()?.running) {
      if (
        pendingTap &&
        pendingTap.serial === frame.serial &&
        Date.now() - pendingTap.at < 350 &&
        Math.hypot(pendingTap.point.x - point.x, pendingTap.point.y - point.y) <
          (frame.width / frame.rect.width) * 12
      ) {
        clearTimeout(pendingTap.timer);
        pendingTap = null;
        return await dispatchGesture({ name: 'mobile_double_tap_on_screen', arguments: point }, frame);
      }
      const tap = { ...frame, point, timer: null as any };
      pendingTap = tap;
      tap.timer = setTimeout(() => {
        if (pendingTap === tap) pendingTap = null;
        dispatchGesture(command, frame).catch((error) => reportProblem(error, 'phone'));
      }, 350);
      return;
    }
    if (pendingTap) {
      clearTimeout(pendingTap.timer);
      pendingTap = null;
    }
    await dispatchGesture(command, frame);
  } catch (error: any) {
    if (start.live) pointerFinished = start.live.cancel();
    reportProblem(error, 'phone');
  }
});
async function flushWheel() {
  clearTimeout(wheelTimer);
  wheelTimer = null;
  if (wheelAnimation !== undefined) cancelAnimationFrame(wheelAnimation);
  wheelAnimation = undefined;
  if (wheelBusy || !wheelPending) return;
  const pending = wheelPending;
  wheelPending = null;
  wheelBusy = true;
  try {
    if (pending.mirrorId) {
      await liveInput(pending, {
        type: 'scroll',
        ...normalizedPoint(pending.point, pending),
        dx: -pending.dx / 100,
        dy: -pending.dy / 100,
      });
    } else {
      const command = wheelGesture(pending.dx, pending.dy, pending.point, pending.width / pending.rect.width);
      if (command) await dispatchGesture(command, pending);
    }
  } catch (error: any) {
    wheelPending = null;
    reportProblem(error, 'phone');
  } finally {
    wheelBusy = false;
    scheduleWheel();
  }
}
function scheduleWheel() {
  if (wheelTimer || wheelAnimation !== undefined || wheelBusy || !wheelPending) return;
  if (wheelPending.mirrorId) wheelAnimation = requestAnimationFrame(() => void flushWheel());
  else wheelTimer = setTimeout(flushWheel, 120);
}
document.addEventListener(
  'wheel',
  (event) => {
    if (!onPhonePicture(event.target) || !S.manual || pointerStart) return;
    event.preventDefault();
    try {
      const frame = manualFrame(),
        old =
          wheelPending?.serial === frame.serial && wheelPending?.mirrorId === frame.mirrorId
            ? wheelPending
            : null,
        unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? frame.rect.height : 1;
      wheelPending = {
        ...frame,
        point: screenPoint(event.clientX, event.clientY, frame.rect, frame.width, frame.height),
        dx: Math.max(-500, Math.min(500, (old?.dx || 0) + event.deltaX * unit)),
        dy: Math.max(-500, Math.min(500, (old?.dy || 0) + event.deltaY * unit)),
      };
      scheduleWheel();
    } catch (error: any) {
      reportProblem(error);
    }
  },
  { passive: false },
);
function renderStartupError(message: string) {
  flushSync(() => useUiStore.getState().setUi({ startupError: message }));
}
api.onState((next: State) => {
  const reconnected = S?.hostDisconnected && !next.hostDisconnected;
  const restored = S?.dataRecovery?.status === 'blocked' && !next.dataRecovery;
  const wasControlled = S?.deviceStatus?.controlConnected;
  S = next;
  phoneGallery.screen(S.screen);
  if (mirror && (S.hostDisconnected || mirror.serial !== viewedSerial())) stopPreview();
  if (!initialized || restored) {
    initialized = true;
    resolveEntry();
    initializeComposer();
    render(false);
  } else if (!composing?.isConnected || draftComposing()) render();
  if (
    !wasControlled &&
    S.deviceStatus?.controlConnected &&
    S.serial === viewedSerial() &&
    previewVisible() &&
    previewTimer &&
    !previewPaused &&
    !document.hidden
  )
    void resumePreview();
  if (reconnected && !S.dataRecovery) flushDrafts();
});
api.onMirror?.((frame: MirrorEvent) => mirror?.receive(frame));
api.onPhoneFrame?.(decodePhoneFrame);
document.addEventListener(
  'load',
  (event) => {
    const target = event.target;
    if (target instanceof HTMLImageElement && target.id === 'phone-image')
      fitPhone(target.naturalWidth, target.naturalHeight);
  },
  true,
);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopMirror(true);
    previewStarting = false;
  } else if (S && previewVisible() && !previewPaused && !previewing()) {
    void resumePreview();
  }
});
api.onAction(async ({ name, args }: any) => {
  try {
    if (name === 'startupError') return renderStartupError(args.message);
    if (name === 'channel') return go(`channel:${args.id}`);
    if (name === 'settings') return go('settings', args.section || section);
    if (name === 'search') {
      await go('history');
      $('#history-search')?.focus();
      return;
    }
    if (name === 'scheduleAttention') {
      await go('schedules');
      useUiStore.getState().setUi({ scheduleRunFocus: args.id || null });
      return;
    }
    if (name === 'new') {
      await go('workbench', section, '');
      $('#draft')?.focus();
      return;
    }
    if (name === 'export') return openExportAction(currentId);
    if (name === 'sidebar') {
      sidebarOpen = !sidebarOpen;
      localStorage.setItem('sidebar', String(sidebarOpen));
      render();
      return;
    }
    if (name === 'phone') return reactHost.togglePhone();
    if (name === 'showPhone') return reactHost.showPhone();
    if (name === 'help') return help();
    if (name === 'deviceHelp') return help('device');
    if (name === 'wechatHelp') return help('wechat');
    if (name === 'rules') return help('rules');
    if (name === 'capabilities') return help('capabilities');
    if (name === 'onboarding') return startOnboardingFlow();
    if (
      name === 'history' ||
      name === 'devices' ||
      name === 'wechat' ||
      name === 'channels' ||
      name === 'skills'
    )
      return go(name);
    if (name === 'current') {
      if (active()) currentId = active().id;
      return go('workbench');
    }
    if (name === 'error') return reportProblem(args.message);
  } catch (error: any) {
    reportProblem(error);
  }
});
async function renameConversationAction(id: string) {
  const title = await useUiStore
    .getState()
    .askPrompt(
      tr('desktop.renameConversation'),
      tr('desktop.conversationTitle'),
      taskFor(id)?.title || '',
      60,
    );
  if (title) await call('task.rename', { id, title });
}
async function openDataFolderAction() {
  await call('app.data');
}
async function ensureDataSharing(review = false) {
  const sharing = S.dataSharing;
  if (!sharing?.required || (!review && sharing.accepted)) return true;
  if (!sharing.token) {
    toast(tr('desktop.dataSharingConfigureModel'));
    return false;
  }
  const accepted = await useUiStore.getState().askDataSharing(sharing.services, sharing.token);
  if (!accepted) return false;
  S = await call('privacy.accept', { token: sharing.token });
  useHostStore.getState().setSnapshot(S);
  return true;
}
async function resetDataAction() {
  if (
    await confirm(
      tr('desktop.startEmptyHistory'),
      tr('desktop.keepDamagedFile'),
      tr('desktop.startEmptyHistory'),
      true,
    )
  )
    return call('app.restoreData', { startEmpty: true });
}
async function startOnboardingFlow() {
  const moved = await go('onboarding');
  if (!moved || !S) return;
  const summary = onboardingSummary(S);
  const completed = new Set<string>(S.onboarding?.completed || []);
  if (summary.model.status === 'ready') completed.add('model');
  else completed.delete('model');
  if (summary.phone.status === 'ready') completed.add('phone');
  else completed.delete('phone');
  const first =
    summary.model.status !== 'ready' ? 'model' : summary.phone.status !== 'ready' ? 'phone' : 'done';
  S = await call('onboarding.progress', { step: first, completed: [...completed] });
  useHostStore.getState().setSnapshot(S);
  render();
  requestAnimationFrame(() => document.getElementById('onboarding-title')?.focus());
}
async function navigateHistoryAction(delta: number) {
  const index = viewIndex + delta;
  const route = viewHistory[index];
  if (!route) return;
  if (route.page === 'phone-control' && previewSerial !== route.phone) {
    stopPreview();
    previewSerial = route.phone;
  }
  await go(route.page, route.section, route.task, index);
}
const reactHost: HostApi = {
  platform: api.platform,
  invoke: (method, args = {}) => api.invoke(method, args),
  installUpdate: async () => {
    if (!(await flushDrafts())) {
      toast(tr('desktop.appUpdateSaveDraft'));
      return;
    }
    const result = await api.invoke('app.installUpdate');
    if (result === 'busy') toast(tr('desktop.appUpdateBusy'));
    else if (result !== 'installing') toast(tr('desktop.appUpdateFailed'));
  },
  refresh: async () => {
    const next = await call('state');
    if (next) {
      S = next;
      useHostStore.getState().setSnapshot(next);
      syncWorkbenchStore();
    }
    return next;
  },
  navigate: (next, nextSection, nextTask) => go(next, nextSection, nextTask),
  newConversation: async () => {
    await go('workbench', section, '');
    $('#draft')?.focus();
  },
  openConversation: (id) => go('workbench', section, id),
  renameConversation: renameConversationAction,
  archiveConversation: async (id) => {
    await call('task.archive', { id });
  },
  openWorkspace: async () => {
    await call('app.workspace');
  },
  toggleSidebar: () => {
    sidebarOpen = !sidebarOpen;
    localStorage.setItem('sidebar', String(sidebarOpen));
    render();
  },
  navigateHistory: navigateHistoryAction,
  connectPhone: (initial = 'usb') => useUiStore.getState().setUi({ connectionGuide: { initial } }),
  recoverHost: recoverHostAction,
  openDataFolder: openDataFolderAction,
  ensureDataSharing,
  openPrivacyPolicy: () => useUiStore.getState().setUi({ privacyPolicyOpen: true }),
  openReportAI: () => useUiStore.getState().setUi({ reportAIOpen: true }),
  restoreData: () => call('app.restoreData'),
  resetData: resetDataAction,
  openActivityTask,
  stopActivityTask,
  continueActivityTask,
  toast,
  confirm,
  thumbnail: (serial) => phoneGallery.get(serial)?.url || '',
  agentOwned: (serial) => phoneAgentOwned(serial),
  openModel: (options = {}) => useUiStore.getState().setUi({ modelEditor: { guided: true, ...options } }),
  openConnection: (initial = 'usb') =>
    useUiStore.getState().setUi({ connectionGuide: { initial, onboarding: true } }),
  inspectDevice: (serial) => {
    previewSerial = serial;
    stopPreview();
    localStorage.setItem('phone-control-device', serial);
    return go('phone-control');
  },
  manageDevice: (serial) => useUiStore.getState().setUi({ deviceDetails: { serial } }),
  selectSkill: async (selection, newTask) => {
    await go('workbench', section, newTask ? '' : undefined);
    if (page !== 'workbench') return;
    draftSkill = selection;
    saveDraftSoon();
    flushDrafts();
    render();
    $('#draft')?.focus();
  },
  openHistory: (source = '') => {
    useUiStore.getState().setUi({ historySource: source, historyPage: 0 });
    return go('history');
  },
  openModelEditor: (id) => useUiStore.getState().setUi({ modelEditor: { id } }),
  startOnboarding: startOnboardingFlow,
  reload: () => render(),
  registerSettingsSave: (target, save) => {
    if (save) settingsSaves.set(target, save);
    else settingsSaves.delete(target);
  },
  consumeDraft: consumeComposerDraft,
  updateDraft: (text) => {
    draft = text;
    saveDraftSoon();
    syncWorkbenchStore();
  },
  beginDraftComposition: (element) => {
    composing = element;
    syncWorkbenchStore();
  },
  endDraftComposition: (text) => {
    if (composing?.id === 'draft') composing = null;
    draft = text;
    saveDraftSoon();
    syncWorkbenchStore();
  },
  setQueuedEdit: (id, text) => {
    queuedEdits.set(id, text);
    syncWorkbenchStore();
  },
  resetWorkbench: () => {
    currentId = '';
    localStorage.removeItem('task');
    phoneOpen = false;
    localStorage.setItem('phone', 'false');
    stopPreview();
    syncWorkbenchStore();
  },
  reportError: (error, area = 'general') => reportProblem(error, area as ProblemArea),
  togglePhone: () => {
    phoneOpen = !phoneOpen;
    localStorage.setItem('phone', String(phoneOpen));
    stopPreview();
    render();
  },
  showPhone: async () => {
    phoneOpen = true;
    localStorage.setItem('phone', 'true');
    await go('workbench');
  },
  sendMessage: async (options = {}) => {
    await sendMessage(options.alternate, options.selection);
  },
  stopTurn: async (id, options = {}) => {
    if (options.manual) {
      if (active()?.id !== id) return;
      const serial = S.serial;
      await controlTurn(id, 'stop', async () => {
        await call('task.stop', { id });
        if (serial) await call('device.sleep', { serial });
      });
      return;
    }
    await controlTurn(id, 'stop', () => call('task.stop', { id }));
  },
  continueTurn: (id, interventionId) =>
    controlTurn(id || '', 'continue', () => call('screen.continue', { id, interventionId })) as Promise<void>,
  confirmTask: async (id, allow, confirmationId) => {
    await call('task.confirm', { id, allow, confirmationId });
  },
  takeover: async (standalone = false) => {
    await takeoverAction(!!standalone);
  },
  retryTask: (id) => retryAction(id),
  copyResult: async (id) => {
    await call('app.copy', { text: taskFor(id)?.result || '' });
    toast(tr('desktop.resultCopied'));
  },
  openExport: (id) => openExportAction(id),
  openDelivery: (id) => openDeliveryAction(id),
  openAttachment: (taskId, attachmentId) => openAttachmentAction(taskId, attachmentId),
  chooseApk: () => chooseApkAction(),
  removeApk: async () => {
    await removeDraftApk(composerSession);
    render();
  },
  attachScreen: () => attachScreenAction(),
  removeAttachment: () => removeAttachmentAction(),
  previewAttachment: () => previewAttachmentAction(),
  viewContext: (taskId, updateId) => viewContextAction(taskId, updateId),
  openScreenshot: (taskId, index) => openScreenshotAction(taskId, index),
  reviewAppPermission: (taskId, permission) => reviewAppPermissionAction(taskId, permission),
  useExample: (prompt) => exampleAction(prompt),
  checkReadyModel: () => checkReadyModelAction(),
  queuedAction: (action, id) => queuedAction(action, id),
  copyFailed: async (id) => {
    if (failedSends.has(id)) await navigator.clipboard.writeText(failedSends.get(id)!.text);
  },
  removeFailed: (id) => {
    failedSends.delete(id);
    render();
  },
  resendHelpLink: (id, interventionId) => call('task.helpLink', { id, interventionId }),
  setPhoneDevice: (serial) => setPhoneDevice(serial),
  phoneTogglePreview: async () => {
    if (!previewing() || previewPaused) {
      await resumePreview();
      return;
    }
    previewPaused = true;
    stopMirror(true);
    render();
  },
  phoneCapture: async () => {
    stopMirror();
    await capture();
  },
  phoneRestartPreview: async () => {
    await resumePreview();
  },
  phoneSaveScreen: () => phoneSaveScreen(),
  phoneSleep: async () => {
    await call('device.sleep', { serial: viewedSerial() });
  },
  phoneWake: async () => {
    await call('device.wake', { serial: viewedSerial() });
  },
  phoneScrcpy: async () => {
    await call('device.preview.open', { serial: viewedSerial() }).catch((error) =>
      reportProblem(error, 'mirror'),
    );
  },
  phoneManualButton: (button) => manualButton(button),
  openPhoneText: (serial) => {
    useUiStore.getState().setUi({
      dialog: { type: 'phoneText', serial: serial || viewedSerial() },
    });
  },
  submitPhoneText: (serial, text) => submitPhoneText(serial, text),
  openPhoneApps: (serial) => openPhoneApps(serial),
  launchPhoneApp: (serial, packageName) => launchPhoneApp(serial, packageName),
  openPhoneNetwork: (serial) => {
    const target = serial || viewedSerial();
    if (target) useUiStore.getState().setUi({ dialog: { type: 'phoneNetwork', serial: target } });
  },
  phoneMediaMounted: (media) => phoneMediaMounted(media),
  phonePointerDown: (event) => phonePointerDown(event),
};
mountApp(reactHost);
mountOverlays(reactHost);
const initial = await api.state();
if (initial?.startupError && !initialized) renderStartupError(initial.startupError);
else if (initial && !initialized) {
  S = initial;
  phoneGallery.screen(S.screen);
  initialized = true;
  resolveEntry();
  initializeComposer();
  render(false);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => S && applyTheme());
