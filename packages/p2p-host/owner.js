const $ = (id) => document.getElementById(id);
const i18n = window.kakaI18n;
const t = i18n ? i18n.t : (key) => key;
const serverText = i18n ? i18n.serverText : (value) => value;
const settingsPage = location.pathname === '/settings';
const token =
  new URLSearchParams(location.hash.slice(1)).get('token') || sessionStorage.getItem('kaka-p2p-admin');
if (token) sessionStorage.setItem('kaka-p2p-admin', token);
if (location.hash) history.replaceState(null, '', location.pathname);
$((settingsPage ? 'settings' : 'share') + '-tab').setAttribute('aria-current', 'page');

let current = null,
  working = false,
  refreshing = false;
let selectedUnlock = '',
  feedback = null,
  lastShare = '';

function applyStaticTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = t(element.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((element) => {
    element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel));
  });
  document.querySelectorAll('[data-lang-toggle]').forEach((element) => {
    element.textContent = i18n && i18n.getLocale() === 'zh-CN' ? 'EN' : '中文';
    element.setAttribute('aria-label', t('owner.language.switch'));
  });
  document.querySelectorAll('[data-site-path]').forEach((element) => {
    if (i18n) element.href = i18n.siteUrl(element.dataset.sitePath);
    element.rel = 'noopener noreferrer';
    element.target = '_blank';
  });
}

function switchLanguage() {
  if (!i18n) return;
  const next = i18n.getLocale() === 'zh-CN' ? 'en' : 'zh-CN';
  i18n.setLocale(next, navigator.language);
  try {
    localStorage.setItem('kakabaka:p2p:language', next);
  } catch {}
  document.documentElement.lang = next;
  document.title = t(settingsPage ? 'owner.pageTitle.settings' : 'owner.pageTitle.share');
  applyStaticTranslations();
  if (current) render();
}

document.documentElement.lang = i18n ? i18n.getLocale() : 'zh-CN';
document.title = t(settingsPage ? 'owner.pageTitle.settings' : 'owner.pageTitle.share');
applyStaticTranslations();
document.querySelectorAll('[data-lang-toggle]').forEach((button) => (button.onclick = switchLanguage));

async function api(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Kaka-Admin': token || '' },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw Error(t('owner.error.connectLocal'));
  });
  if (response.status === 401) throw Error(t('owner.error.unauthorized'));
  const data = await response.json().catch(() => {
    throw Error(t('owner.error.invalidState'));
  });
  if (!response.ok) throw Error(serverText(data.error) || t('owner.error.requestFailed'));
  return data;
}

function showError(message = '', source = 'action') {
  message = serverText(message);
  $('error').textContent = message;
  $('error').hidden = !message;
  $('error').dataset.source = source;
}

function updateDevices(select, devices, preferred) {
  const options = devices.length ? devices : [{ serial: '', name: t('owner.device.none') }];
  if (
    Array.from(select.options).some(
      (option, i) => option.value !== options[i]?.serial || option.text !== options[i]?.name,
    ) ||
    select.options.length !== options.length
  ) {
    const selected = select.value || preferred;
    select.replaceChildren(...options.map((device) => new Option(device.name, device.serial)));
    if (options.some((device) => device.serial === selected)) select.value = selected;
  }
}

function renderShare() {
  const { devices, share, starting } = current;
  const focus = document.activeElement;
  updateDevices($('device'), devices);
  $('device').disabled = !devices.length || working || starting;
  $('create').hidden = Boolean(share);
  $('empty').hidden = Boolean(devices.length || share);
  $('sharing').hidden = !share;
  $('start').disabled = working || starting || !devices.length;
  $('start').textContent = working || starting ? t('owner.share.preparing') : t('owner.share.create');
  $('end').disabled = working;
  if (!share) {
    if (lastShare) {
      $('share-feedback').textContent = t('owner.share.ended');
      $('share-feedback').hidden = false;
      if (focus === document.body || $('sharing').contains(focus)) $('start').focus();
    }
    lastShare = '';
    $('message').textContent = '';
    $('share-url').value = '';
    return;
  }
  const started = lastShare !== share.url;
  if (started) {
    lastShare = share.url;
    $('message').textContent = '';
    $('allow-unlock').checked = false;
    $('share-feedback').hidden = true;
  }
  const shareState = serverText(share.state);
  if ($('share-state').textContent !== shareState) $('share-state').textContent = shareState;
  if (started && (focus === document.body || $('create').contains(focus))) $('share-state').focus();
  const invitation = new URL(share.url);
  invitation.hash = new URLSearchParams({ key: share.password }).toString();
  $('share-url').value = invitation.href;
  const left = Math.max(0, Math.ceil((share.expiresAt - Date.now()) / 1000));
  const access = share.viewerUnlock
    ? t('owner.share.access.controlUnlock')
    : share.control
      ? t('owner.share.access.control')
      : t('owner.share.access.view');
  $('expiry').textContent =
    t('owner.share.expiryLeft', {
      p0: Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'),
    }) +
    ' · ' +
    access +
    (share.invitationStarted ? ' · ' + t('owner.share.bound') : '');
  $('diagnostics').textContent = JSON.stringify(
    {
      directOnly: current.directOnly,
      connection: share.connectionState || t('owner.share.waitingVisitor'),
      frames: share.frames,
      screen: share.width + ' × ' + share.height,
      controls: share.controls,
      mappings: share.mappings,
    },
    null,
    2,
  );
}

function renderPermission() {
  const control = $('control').checked;
  $('allow-unlock-row').hidden = $('allow-unlock-hint').hidden = !control;
  $('allow-unlock').disabled = !control;
  if (!control) $('allow-unlock').checked = false;
}

function renderSettings() {
  const { devices, share, starting, unlockAvailable } = current;
  const select = $('unlock-device');
  const kind = $('unlock-kind');
  const secret = $('unlock-secret');
  updateDevices(select, devices, share?.serial);
  const device = devices.find((item) => item.serial === select.value);
  const unlock = device?.unlock || {};
  if (selectedUnlock !== select.value) {
    selectedUnlock = select.value;
    feedback = null;
    kind.value = unlock.kind || 'pin';
    secret.value = '';
  }
  const usable = Boolean(device?.unlock && unlockAvailable);
  const disabled = working || starting || !usable || unlock.busy;
  select.disabled = working || !device;
  kind.disabled = secret.disabled = disabled;
  $('unlock-save').disabled = disabled;
  $('unlock-test').disabled =
    disabled || !unlock.configured || unlock.blocked || Boolean(share && share.serial !== select.value);
  $('unlock-remove').disabled = disabled || !unlock.configured;
  const pin = kind.value === 'pin';
  secret.inputMode = pin ? 'numeric' : 'text';
  secret.maxLength = pin ? 16 : 64;
  if (pin) secret.pattern = '[0-9]{4,16}';
  else secret.removeAttribute('pattern');
  const needsSecret = !unlock.configured || unlock.blocked || kind.value !== unlock.kind;
  secret.required = needsSecret;
  secret.placeholder = needsSecret
    ? pin
      ? t('owner.unlock.placeholderPin')
      : t('owner.unlock.placeholderPassword')
    : t('owner.unlock.placeholderSaved');

  let status = unlock.configured ? t('owner.unlock.enabled') : t('owner.unlock.notConfigured');
  if (!unlockAvailable) status = t('owner.unlock.noStorage');
  else if (!device) status = t('owner.unlock.connectDevice');
  else if (!usable) status = t('owner.unlock.identity');
  else if (unlock.busy) status = t('owner.unlock.checking');
  else if (unlock.blocked) status = t('owner.unlock.blocked');
  else if (share && share.serial !== select.value) status += ' ' + t('owner.unlock.otherShare');
  const actionStatus = usable && (working || !unlock.blocked || feedback?.error) ? feedback : null;
  const output = $('unlock-state');
  const message = actionStatus ? t(actionStatus.message) : status;
  if (output.textContent !== message) output.textContent = message;
  output.dataset.error = String(actionStatus?.error || Boolean(unlock.blocked));
}

function render() {
  if (!current) return;
  if (settingsPage) renderSettings();
  else renderShare();
}

async function refresh() {
  if (working || refreshing || !token || document.hidden) return;
  refreshing = true;
  try {
    const state = await api(settingsPage ? '/api/state' : '/api/state?view=share');
    if (working) return;
    if ($('error').dataset.source === 'poll') showError();
    current = state;
    $('share-page').hidden = settingsPage;
    $('settings-page').hidden = !settingsPage;
    render();
  } catch (error) {
    if ($('error').hidden || $('error').dataset.source === 'poll') showError(error.message, 'poll');
  } finally {
    refreshing = false;
  }
}

async function shareAction(path, body) {
  if (working) return;
  working = true;
  showError();
  render();
  try {
    await api(path, body);
  } catch (error) {
    showError(error.message);
  } finally {
    working = false;
    await refresh();
    render();
  }
}

$('control').onchange = renderPermission;
renderPermission();
$('create').onsubmit = (event) => {
  event.preventDefault();
  const select = $('device');
  if (!select.value || $('start').disabled) return;
  void shareAction('/api/share', {
    serial: select.value,
    deviceName: select.selectedOptions[0].text,
    minutes: Number($('minutes').value),
    control: $('control').checked,
    viewerUnlock: $('control').checked && $('allow-unlock').checked,
  });
};
$('end').onclick = () => shareAction('/api/end', {});

async function copy(id, message) {
  const input = $(id);
  try {
    await navigator.clipboard.writeText(input.value);
    $('message').textContent = message;
  } catch {
    input.focus();
    input.select();
    $('message').textContent = t('owner.copy.selected');
  }
}
$('copy-link').onclick = () => copy('share-url', t('owner.copy.copied'));

$('unlock-kind').onchange = () => {
  feedback = null;
  renderSettings();
};
$('unlock-device').onchange = renderSettings;

async function unlockAction(path, body, pending, done) {
  if (working) return;
  working = true;
  feedback = { message: pending };
  renderSettings();
  try {
    feedback = done(await api(path, body));
  } catch (error) {
    feedback = { message: error.message, error: true };
  } finally {
    working = false;
    await refresh();
    renderSettings();
  }
}
$('unlock-form').onsubmit = (event) => {
  event.preventDefault();
  if ($('unlock-save').disabled) return;
  const password = $('unlock-secret').value;
  $('unlock-secret').value = '';
  void unlockAction(
    '/api/device-unlock',
    {
      serial: $('unlock-device').value,
      mode: 'automatic',
      kind: $('unlock-kind').value,
      password,
    },
    'owner.unlock.encrypting',
    () => ({ message: 'owner.unlock.saved' }),
  );
};
$('unlock-test').onclick = () =>
  unlockAction(
    '/api/device-unlock/test',
    { serial: $('unlock-device').value },
    'owner.unlock.checking',
    (result) => ({
      message: result.state === 'unlocked' ? 'owner.unlock.alreadyUnlocked' : serverText(result.message),
      error: result.state !== 'unlocked',
    }),
  );
$('unlock-remove').onclick = () => {
  $('unlock-secret').value = '';
  return unlockAction(
    '/api/device-unlock',
    {
      serial: $('unlock-device').value,
      mode: 'manual',
    },
    'owner.unlock.disabling',
    () => ({ message: 'owner.unlock.disabled' }),
  );
};

$('network-check').onclick = async () => {
  const button = $('network-check');
  button.disabled = true;
  $('network-message').textContent = t('owner.network.checking');
  $('network-results').hidden = true;
  try {
    const result = await api('/api/network-settings');
    $('firewall-state').textContent =
      { ready: t('owner.network.ready'), incomplete: t('owner.network.incomplete') }[result.firewall] ||
      t('owner.network.unreadable');
    $('ipv4-state').textContent =
      { installed: t('owner.network.ready'), optional: t('owner.network.optional') }[result.ipv4] ||
      t('owner.network.unverifiable');
    $('network-results').hidden = false;
    $('network-message').textContent = t('owner.network.done');
  } catch (error) {
    $('network-message').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

if (token) {
  void refresh();
  setInterval(refresh, 2000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh();
  });
} else {
  showError(t('owner.error.unauthorized'));
}
