import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { t as tr, getLocale } from '../../../../../packages/i18n/src/index.mjs';
import { releaseInfo } from '../../../../../packages/shared/src/release-info.mjs';
import { terminalStatuses } from '../../../../../packages/shared/src/task-status.mjs';
import { modelApiLabel } from '../lib/models.js';
import { phoneNetworkRouteLabel, udpDescription } from '../lib/phone-network.js';
import { errorDetail } from '../lib/feedback.js';
import { friendlyModel } from '../lib/format.js';
import { deviceNameFor } from '../ui/labels.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { useSettingsDraft } from '../state/settings-drafts.js';
import { formatTime, StatusBadge } from '../lib/helpers.js';
import { Button, IconButton } from '../components/button.js';
import { Dialog } from '../components/dialog.js';
import { Icon } from '../components/icon.js';
import { DecisionSection } from './decision.js';
import { MirrorNetwork } from './mirror-network.js';

const sections = () => [
  ['general', tr('desktop.general'), 'settings'],
  ['models', tr('desktop.models'), 'cpu'],
  ['network', tr('desktop.network'), 'network'],
  ['data', tr('desktop.dataControls'), 'archive'],
  ['diagnostics', tr('desktop.diagnostics'), 'pulse'],
  ['help', tr('common.help'), 'help'],
  ['about', tr('desktop.about'), 'info'],
];

export function SettingsSectionPicker({ compact = false }: { compact?: boolean }) {
  const host = useHost();
  const section = useUiStore((state) => state.section);
  const items = sections();
  return (
    <select
      id={compact ? 'settings-compact-picker' : 'settings-section-picker'}
      className={compact ? 'settings-compact-picker' : 'settings-section-picker'}
      aria-label={tr('desktop.settingsSections')}
      value={items.some(([id]) => id === section) ? section : 'general'}
      onChange={(event) => {
        const picker = event.currentTarget;
        if (picker.value === 'help') {
          picker.value = items.some(([id]) => id === section) ? section : 'general';
          void host
            .invoke('app.openSite', { path: '/docs/', locale: getLocale() })
            .catch((error) => host.reportError(error));
          return;
        }
        void host
          .navigate('settings', picker.value)
          .then((moved) => {
            if (moved) picker.focus({ preventScroll: true });
          })
          .catch((error) => host.reportError(error));
      }}
    >
      {items.map(([id, label]) => (
        <option value={id} key={id}>
          {label}
        </option>
      ))}
    </select>
  );
}

function Row({
  label,
  help,
  htmlFor,
  children,
}: {
  label: string;
  help?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="setting-row">
      <div>
        <label htmlFor={htmlFor}>{label}</label>
        {help ? <p>{help}</p> : null}
      </div>
      {children}
    </div>
  );
}

function Select({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <select id={id} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {children}
    </select>
  );
}

function useLocal<T>(value: T) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  return [local, setLocal] as const;
}

type InstalledApp = { packageName: string; name: string };

function PhoneOperationSettings({ snapshot }: { snapshot: any }) {
  const host = useHost();
  const { settings } = snapshot;
  const mode = settings.phoneObservationMode || 'image';
  const phones = (snapshot.devices || []).filter((phone: any) => phone.state === 'device');
  const [selected, setSelected] = useState('');
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState<string | null>(null);
  const [inventory, setInventory] = useState<{ key: string; apps: InstalledApp[] | null } | null>(null);
  const phone = phones.find((phone: any) => phone.serial === (selected || snapshot.serial)) || phones[0];
  const serial = phone?.serial || '';
  const key = JSON.stringify([serial, phone?.identity, phone?.transportId, refresh]);
  const list = inventory?.key === key ? inventory : null;
  const invoke = host.invoke;

  useEffect(() => {
    if (mode !== 'manual' || !serial) {
      setInventory(null);
      return;
    }
    let stale = false;
    void invoke('settings.phone.apps', { serial }).then(
      (apps: InstalledApp[]) => {
        if (stale) return;
        const collator = new Intl.Collator(getLocale(), { numeric: true });
        apps.sort((a, b) => collator.compare(a.name, b.name) || a.packageName.localeCompare(b.packageName));
        setInventory({ key, apps });
      },
      () => {
        if (!stale) setInventory({ key, apps: null });
      },
    );
    return () => {
      stale = true;
    };
  }, [invoke, mode, key, serial]);

  async function save(method: string, args: object, id: string) {
    setSaving(id);
    try {
      await host.invoke(method, args);
      await host.refresh();
    } catch (error) {
      host.reportError(error);
    } finally {
      setSaving(null);
    }
  }

  const search = query.trim().normalize('NFKC').toLowerCase();
  const apps = list?.apps?.filter(({ name, packageName }) =>
    `${name} ${packageName}`.normalize('NFKC').toLowerCase().includes(search),
  );
  return (
    <>
      <h2 className="settings-group-title" id="settings-phone-operation">
        {tr('desktop.phoneOperation')}
      </h2>
      <section className="settings-group" aria-labelledby="settings-phone-operation">
        <Row
          label={tr('desktop.phoneOperationMode')}
          help={tr('desktop.phoneOperationModeHelp')}
          htmlFor="setting-phone-operation-mode"
        >
          <select
            id="setting-phone-operation-mode"
            value={mode}
            disabled={saving !== null}
            onChange={(event) =>
              void save('settings.save', { phoneObservationMode: event.target.value }, 'mode')
            }
          >
            <option value="accessibility">{tr('desktop.phoneOperationAccessibility')}</option>
            <option value="image">{tr('desktop.phoneOperationImage')}</option>
            <option value="manual">{tr('desktop.phoneOperationManual')}</option>
          </select>
        </Row>
        {mode === 'manual' && (
          <>
            <p className="phone-operation-status">{tr('desktop.phoneOperationManualHelp')}</p>
            {serial ? (
              <>
                <Row label={tr('desktop.phoneOperationApps')} htmlFor="setting-phone-operation-device">
                  <Select
                    id="setting-phone-operation-device"
                    label={tr('desktop.phoneOperationApps')}
                    value={serial}
                    onChange={(value) => {
                      setSelected(value);
                      setQuery('');
                    }}
                  >
                    {phones.map((device: any) => (
                      <option key={device.serial} value={device.serial}>
                        {deviceNameFor(snapshot, device.serial)}
                      </option>
                    ))}
                  </Select>
                </Row>
                <div className="phone-operation-search">
                  <input
                    type="search"
                    aria-label={tr('desktop.searchApps')}
                    placeholder={tr('desktop.searchApps')}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <Button
                    icon="refresh"
                    label={tr('desktop.refreshApps')}
                    onClick={() => setRefresh((value) => value + 1)}
                  />
                </div>
                {apps?.length ? (
                  <ul className="phone-operation-apps" aria-label={tr('desktop.phoneOperationApps')}>
                    {apps.map(({ name, packageName }) => (
                      <li className="setting-row" key={packageName}>
                        <div>
                          <label htmlFor={`phone-mode-${packageName}`}>{name}</label>
                          {name !== packageName && <p>{packageName}</p>}
                        </div>
                        <select
                          id={`phone-mode-${packageName}`}
                          value={settings.phoneAppModes?.[packageName] || 'accessibility'}
                          disabled={saving !== null}
                          onChange={(event) =>
                            void save(
                              'settings.phone.appMode',
                              { packageName, mode: event.target.value },
                              packageName,
                            )
                          }
                        >
                          <option value="accessibility">{tr('desktop.phoneOperationAccessibility')}</option>
                          <option value="image">{tr('desktop.phoneOperationImage')}</option>
                        </select>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="phone-operation-status" role="status">
                    {!list
                      ? tr('desktop.phoneOperationAppsLoading')
                      : !list.apps
                        ? tr('desktop.phoneOperationAppsFailed')
                        : tr('desktop.appsFound')}
                  </p>
                )}
              </>
            ) : (
              <p className="phone-operation-status" role="status">
                {tr('common.connectPhoneFirst')}
              </p>
            )}
          </>
        )}
      </section>
    </>
  );
}

function GeneralSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot)!;
  const settings = snapshot.settings;
  const modifier = host.platform === 'darwin' ? '⌘' : 'Ctrl';
  const [language, setLanguage] = useLocal(settings.language || 'system');
  const [theme, setTheme] = useLocal(settings.theme || 'system');
  const [textScale, setTextScale] = useLocal(String(settings.textScale || 100));
  const [sendMode, setSendMode] = useLocal(settings.sendMode || 'enter');
  const [followUp, setFollowUp] = useLocal(settings.followUpBehavior || 'steer');
  const [notifications, setNotifications] = useLocal(!!settings.notifications);
  const [closeBehavior, setCloseBehavior] = useLocal(settings.closeBehavior || 'background');
  const [login, setLogin] = useLocal(!!snapshot.loginItem?.enabled);
  const [keepAwake, setKeepAwake] = useLocal(!!settings.keepAwake);
  async function save(patch: any) {
    await host.invoke('settings.save', patch);
    await host.refresh();
    host.reload();
  }
  return (
    <>
      <h1>{tr('desktop.general')}</h1>
      <h2 className="settings-group-title" id="settings-interface">
        {tr('desktop.settingsInterface')}
      </h2>
      <section className="settings-group" aria-labelledby="settings-interface">
        <Row label={tr('desktop.language')} help={tr('desktop.languageUsedApp')} htmlFor="setting-language">
          <Select
            id="setting-language"
            label={tr('desktop.language')}
            value={language}
            onChange={(value) => {
              setLanguage(value);
              void save({ language: value });
            }}
          >
            <option value="system">{tr('desktop.system')}</option>
            <option value="zh-CN">简体中文</option>
            <option value="en">English</option>
          </Select>
        </Row>
        <Row label={tr('desktop.theme')} help={tr('desktop.chooseAppAppearance')} htmlFor="setting-theme">
          <Select
            id="setting-theme"
            label={tr('desktop.theme')}
            value={theme}
            onChange={(value) => {
              setTheme(value);
              void save({ theme: value });
            }}
          >
            <option value="system">{tr('desktop.system')}</option>
            <option value="light">{tr('desktop.light')}</option>
            <option value="dark">{tr('desktop.dark')}</option>
          </Select>
        </Row>
        <Row
          label={tr('desktop.textSize')}
          help={tr('desktop.adjustSizeInterface')}
          htmlFor="setting-text-scale"
        >
          <Select
            id="setting-text-scale"
            label={tr('desktop.textSize')}
            value={textScale}
            onChange={(value) => {
              setTextScale(value);
              void save({ textScale: Number(value) });
            }}
          >
            {[100, 125, 150, 200].map((scale) => (
              <option value={scale} key={scale}>
                {scale}%
              </option>
            ))}
          </Select>
        </Row>
      </section>
      <h2 className="settings-group-title" id="settings-messages">
        {tr('common.messages')}
      </h2>
      <section className="settings-group" aria-labelledby="settings-messages">
        <Row
          label={tr('desktop.sendShortcut')}
          help={tr('desktop.chooseShortcutSending')}
          htmlFor="setting-send-mode"
        >
          <Select
            id="setting-send-mode"
            label={tr('desktop.sendShortcut')}
            value={sendMode}
            onChange={(value) => {
              setSendMode(value);
              void save({ sendMode: value });
            }}
          >
            <option value="enter">Enter</option>
            <option value="multiline">{tr('desktop.useEnterMultiple', { p0: modifier })}</option>
            <option value="modifier">{tr('desktop.alwaysUseEnter', { p0: modifier })}</option>
          </Select>
        </Row>
        <Row
          label={tr('desktop.followBehavior')}
          help={tr('desktop.chooseNewMessages')}
          htmlFor="setting-follow-up"
        >
          <Select
            id="setting-follow-up"
            label={tr('desktop.followBehavior')}
            value={followUp}
            onChange={(value) => {
              setFollowUp(value);
              void save({ followUpBehavior: value });
            }}
          >
            <option value="steer">{tr('desktop.steerCurrentTask2')}</option>
            <option value="queue">{tr('desktop.queueNextTurn')}</option>
          </Select>
        </Row>
        <Row
          label={tr('desktop.notifyInputNeeded')}
          help={tr('desktop.sendDesktopNotification')}
          htmlFor="setting-notifications"
        >
          <input
            type="checkbox"
            id="setting-notifications"
            aria-label={tr('desktop.notifyInputNeeded')}
            checked={notifications}
            onChange={(event) => {
              setNotifications(event.target.checked);
              void save({ notifications: event.target.checked });
            }}
          />
        </Row>
      </section>
      <PhoneOperationSettings snapshot={snapshot} />
      <h2 className="settings-group-title" id="settings-startup">
        {tr('desktop.settingsStartup')}
      </h2>
      <section className="settings-group" aria-labelledby="settings-startup">
        <Row
          label={tr('desktop.closingWindow')}
          help={
            settings.closeBehavior === 'quit'
              ? tr('desktop.closingWindowQuits')
              : tr('desktop.appStillReceive')
          }
          htmlFor="setting-close"
        >
          <Select
            id="setting-close"
            label={tr('desktop.windowCloseBehavior')}
            value={closeBehavior}
            onChange={(value) => {
              setCloseBehavior(value);
              void save({ closeBehavior: value });
            }}
          >
            <option value="background">{tr('desktop.runBackground')}</option>
            <option value="quit">{tr('desktop.quitApp')}</option>
          </Select>
        </Row>
        {snapshot.loginItem?.supported ? (
          <Row
            label={tr('desktop.startLogin')}
            help={snapshot.loginItem.requiresApproval ? tr('desktop.allowKakabakaSystem') : ''}
            htmlFor="setting-login"
          >
            <input
              type="checkbox"
              id="setting-login"
              aria-label={tr('desktop.startLogin')}
              checked={login}
              onChange={(event) => {
                setLogin(event.target.checked);
                void (async () => {
                  await host.invoke('app.autostart', { enabled: event.target.checked });
                  await host.refresh();
                })();
              }}
            />
          </Row>
        ) : null}
        <Row
          label={tr('desktop.keepComputerAwake')}
          help={tr('desktop.restoreSystemSleep')}
          htmlFor="setting-keepawake"
        >
          <input
            type="checkbox"
            id="setting-keepawake"
            aria-label={tr('desktop.keepComputerAwake')}
            checked={keepAwake}
            onChange={(event) => {
              setKeepAwake(event.target.checked);
              void save({ keepAwake: event.target.checked });
            }}
          />
        </Row>
      </section>
    </>
  );
}

function ModelsSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot)!;
  const [checking, setChecking] = useState('');
  async function check(id: string) {
    setChecking(id);
    try {
      const result = await host.invoke('model.checkSaved', { id });
      host.toast(result.verified ? tr('desktop.modelPassedCheck') : tr('desktop.modelPassCheck'));
      await host.refresh();
    } catch (cause: any) {
      host.toast(errorDetail(cause));
    } finally {
      setChecking('');
    }
  }
  async function remove(id: string) {
    const model = snapshot.models.find((entry: any) => entry.id === id);
    if (
      !(await host.confirm(
        tr('desktop.deleteModelConfiguration'),
        tr('desktop.deleteLocallyStored', { p0: model?.name || '' }),
        tr('desktop.deleteConfiguration'),
        true,
      ))
    )
      return;
    await host.invoke('model.delete', { id });
    await host.refresh();
  }
  return (
    <>
      <div className="section-head">
        <div>
          <h1>{tr('desktop.mainModel')}</h1>
          {snapshot.models.length ? <p className="muted">{tr('desktop.modelCheckUsage')}</p> : null}
        </div>
        <Button
          label={tr('desktop.addModel')}
          icon="plus"
          variant="primary"
          data-testid="addModel"
          onClick={() => host.openModelEditor()}
        />
      </div>
      <div className="model-list">
        {snapshot.models.length ? (
          snapshot.models.map((model: any) => (
            <div className="model-row" key={model.id}>
              <div className="model-name">
                <h2>{friendlyModel(model)}</h2>
                {model.id === snapshot.selectedModel ? (
                  <span className="default-label">{tr('desktop.default')}</span>
                ) : null}
              </div>
              <div className="row-actions">
                <Button
                  label={tr('common.checkConnection')}
                  icon="refresh"
                  variant="quiet small"
                  data-testid="testSavedModel"
                  data-id={model.id}
                  disabled={checking === model.id}
                  onClick={() => void check(model.id)}
                />
                <Button
                  label={tr('common.edit')}
                  className="small"
                  data-testid="editModel"
                  data-id={model.id}
                  onClick={() => host.openModelEditor(model.id)}
                />
                <details className="menu" data-detail={`model-menu-${model.id}`}>
                  <summary aria-label={tr('desktop.modelActions')}>
                    <Icon name="more" />
                  </summary>
                  <div className="menu-content">
                    {model.id !== snapshot.selectedModel ? (
                      <Button
                        label={tr('desktop.setDefault')}
                        icon="check"
                        data-testid="defaultModel"
                        data-id={model.id}
                        onClick={() =>
                          void (async () => {
                            await host.invoke('model.select', { id: model.id });
                            await host.refresh();
                          })()
                        }
                      />
                    ) : null}
                    <Button
                      label={tr('desktop.deleteConfiguration')}
                      icon="close"
                      variant="danger quiet"
                      data-testid="deleteModel"
                      data-id={model.id}
                      onClick={() => void remove(model.id)}
                    />
                  </div>
                </details>
              </div>
              <details data-detail={`model-${model.id}`}>
                <summary>
                  <Icon name="chevron" />
                  {tr('desktop.advancedOptions')}
                </summary>
                <p>{modelApiLabel(model.api)}</p>
                <p className="mono">
                  {model.model}
                  <br />
                  {model.baseUrl}
                </p>
                <p className="muted">
                  {model.hasKey ? tr('desktop.keyStoredSecurely') : tr('desktop.keySaved')}
                </p>
              </details>
            </div>
          ))
        ) : (
          <div className="empty">
            <Icon name="plus" />
            <h2>{tr('desktop.addFirstModel')}</h2>
            <p>{tr('desktop.addModelSupports')}</p>
            <Button
              label={tr('desktop.addModel')}
              icon="plus"
              variant="primary"
              data-testid="addModel"
              onClick={() => host.openModelEditor()}
            />
          </div>
        )}
      </div>
      <details className="advanced-section" data-detail="decision-config">
        <summary>
          {tr('common.decisionModel')}
          <Icon name="chevron" />
        </summary>
        <DecisionSection />
      </details>
    </>
  );
}

type NetworkDraft = { type: string; hostName: string; port: string; route: string };

function NetworkSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot)!;
  const proxy = snapshot.settings.networkProxy;
  const { draft, setDraft, clearSavedDraft } = useSettingsDraft<NetworkDraft>('network');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [switchingToNative, setSwitchingToNative] = useState(false);
  const saveInFlight = useRef<Promise<void> | null>(null);
  const saveFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (saving || !saveFocus.current) return;
    document.getElementById(saveFocus.current)?.focus({ preventScroll: true });
    saveFocus.current = null;
  }, [saving]);
  const savedType = proxy?.type || 'default';
  const savedRoute = snapshot.settings.phoneNetworkRoute || 'direct';
  const current = draft || {
    type: savedType,
    hostName: proxy?.host || '',
    port: proxy ? String(proxy.port) : '',
    route: savedRoute,
  };
  const { type, hostName, port, route } = current;
  const validPort = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535;
  const dirty =
    type !== savedType ||
    (type !== 'default' &&
      (hostName !== (proxy?.host || '') || port !== (proxy ? String(proxy.port) : ''))) ||
    route !== savedRoute;
  function update(patch: Partial<NetworkDraft>) {
    setDraft({ ...current, ...patch });
    setStatus('');
  }
  function save(onLeave = false, immediateRoute?: 'native') {
    if (saveInFlight.current) return saveInFlight.current;
    if (!immediateRoute && (!draft || !dirty)) {
      if (draft) clearSavedDraft(draft);
      return Promise.resolve();
    }
    if (onLeave && (type === 'default' ? route === 'app-proxy' : !hostName.trim() || !validPort)) {
      host.toast(tr('desktop.settingsDraftKept'));
      return Promise.resolve();
    }
    setSaving(true);
    if (immediateRoute) setSwitchingToNative(true);
    setStatus('');
    saveInFlight.current = (async () => {
      await host.invoke(
        'settings.network.save',
        immediateRoute
          ? { phoneRoute: immediateRoute }
          : {
              proxy: type === 'default' ? null : { type, host: hostName, port: Number(port) },
              phoneRoute: route,
            },
      );
      await host.refresh();
      if (draft) {
        if (immediateRoute) setDraft({ ...draft, route: immediateRoute });
        else clearSavedDraft(draft);
      }
      if (!onLeave) saveFocus.current = immediateRoute ? 'setting-phone-network-route' : 'setting-proxy-type';
    })()
      .catch((cause) => {
        setStatus(errorDetail(cause) || tr('desktop.settingsSavedRetry'));
        if (onLeave) {
          host.toast(tr('desktop.settingsDraftKept'));
          return;
        }
        saveFocus.current =
          immediateRoute || type === 'default'
            ? 'setting-phone-network-route'
            : !validPort
              ? 'setting-proxy-port'
              : 'setting-proxy-host';
      })
      .finally(() => {
        saveInFlight.current = null;
        if (immediateRoute) setSwitchingToNative(false);
        setSaving(false);
      });
    return saveInFlight.current;
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    host.registerSettingsSave('network', () => saveRef.current(true));
    return () => host.registerSettingsSave('network', null);
  }, [host]);
  return (
    <>
      <h1>{tr('desktop.network')}</h1>
      <MirrorNetwork />
      <section className="settings-group network-settings">
        <Row
          label={tr('desktop.proxyMode')}
          help={tr('desktop.appliesNewNetwork')}
          htmlFor="setting-proxy-type"
        >
          <select
            id="setting-proxy-type"
            aria-label={tr('desktop.proxyMode')}
            value={type}
            disabled={saving}
            onChange={(event) => update({ type: event.target.value })}
          >
            <option value="default">{tr('desktop.defaultNetwork')}</option>
            <option value="http">HTTP</option>
            <option value="socks5">SOCKS5</option>
          </select>
        </Row>
        <div id="proxy-fields" className="form-grid" hidden={type === 'default'}>
          <div className="field">
            <label htmlFor="setting-proxy-host">{tr('desktop.proxyAddress')}</label>
            <input
              id="setting-proxy-host"
              value={hostName}
              placeholder="127.0.0.1"
              maxLength={253}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="network-save-status"
              disabled={saving}
              onChange={(event) => update({ hostName: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="setting-proxy-port">{tr('desktop.proxyPort')}</label>
            <input
              id="setting-proxy-port"
              type="number"
              value={port}
              required
              min={1}
              max={65535}
              step={1}
              inputMode="numeric"
              aria-describedby="network-save-status"
              disabled={saving}
              onChange={(event) => update({ port: event.target.value })}
            />
          </div>
        </div>
        <Row label={tr('desktop.phoneInternetConnection')} htmlFor="setting-phone-network-route">
          <select
            id="setting-phone-network-route"
            aria-label={tr('desktop.phoneInternetConnection')}
            aria-describedby="phone-network-route-help"
            value={switchingToNative ? 'native' : route}
            disabled={saving}
            onChange={(event) => {
              const next = event.target.value;
              if (next === 'native' && savedRoute !== 'native') void save(false, next);
              else update({ route: next });
            }}
          >
            {['native', 'direct', 'app-proxy'].map((choice) => (
              <option key={choice} value={choice}>
                {phoneNetworkRouteLabel(choice)}
              </option>
            ))}
          </select>
        </Row>
        <p id="phone-network-route-help" className="muted phone-network-udp" aria-live="polite">
          {route === 'app-proxy' && type !== 'default' && !switchingToNative && (
            <>{tr('desktop.phoneNetworkProxyHelp')} </>
          )}
          {switchingToNative ? (
            tr('desktop.settings.stoppingSharing')
          ) : (
            <span>{udpDescription(route, type === 'default' ? undefined : type)}</span>
          )}
        </p>
        <div className="save-bar">
          <Button
            label={tr('desktop.saveSettings')}
            variant="primary"
            data-testid="saveNetwork"
            {...(saving ? { 'aria-busy': 'true' } : {})}
            disabled={saving || !dirty}
            onClick={() => void save()}
          />
          <Button
            label={tr('desktop.discardChanges')}
            variant="quiet"
            data-testid="discardSettings"
            disabled={saving || !dirty}
            onClick={() => {
              setDraft();
              setStatus('');
              document.getElementById('setting-proxy-type')?.focus({ preventScroll: true });
              requestAnimationFrame(() =>
                document.getElementById('setting-proxy-type')?.focus({ preventScroll: true }),
              );
            }}
          />
        </div>
        <p id="network-save-status" className={`save-status${status ? ' error' : ''}`} role="status">
          {status}
        </p>
      </section>
    </>
  );
}

function DataSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot)!;
  const [pendingSaves, setPendingSaves] = useState(0);
  const [failure, setFailure] = useState('');
  const [screenshots, setScreenshots] = useLocal(snapshot.settings.saveScreenshots !== false);
  const [retentionDays, setRetentionDays] = useLocal(String(snapshot.settings.screenshotDays || 0));
  const chain = useRef(Promise.resolve());
  const saving = pendingSaves > 0;
  async function save(patch: any) {
    setPendingSaves((count) => count + 1);
    const job = chain.current
      .catch(() => {})
      .then(async () => {
        setFailure('');
        await host.invoke('settings.save', patch);
        await host.refresh();
      });
    chain.current = job;
    try {
      await job;
    } catch (cause: any) {
      setFailure(errorDetail(cause) || tr('desktop.settingsSavedRetry'));
    } finally {
      setPendingSaves((count) => count - 1);
    }
  }
  async function screenshotDays(days: number) {
    if (
      days &&
      !(await host.confirm(
        tr('desktop.changeScreenshotRetention'),
        tr('desktop.historyScreenshotsOlder'),
        tr('common.save'),
      ))
    )
      return;
    await save({ screenshotDays: days });
  }
  async function cleanArchived() {
    const preview = await host.invoke('data.archivePreview');
    if (!preview.tasks && !preview.files) {
      host.toast(tr('desktop.archivedRecordsClear'));
      return;
    }
    if (
      !(await host.confirm(
        tr('desktop.clearArchivedConversations'),
        tr('desktop.clearExchangesScreenshots', {
          p0: preview.tasks,
          p1: preview.screenshots,
          p2: preview.files,
          p3: (preview.bytes / 1024 / 1024).toFixed(2),
        }),
        tr('desktop.deleteLocalRecords'),
        true,
      ))
    )
      return;
    await host.invoke('data.cleanArchived');
    host.toast(tr('desktop.archivedRecordsClear'));
    await host.refresh();
  }
  return (
    <>
      <h1>{tr('desktop.dataControls')}</h1>
      <h2 className="settings-group-title" id="settings-screenshots">
        {tr('desktop.settingsScreenshots')}
      </h2>
      <section className="settings-group" aria-labelledby="settings-screenshots">
        <Row
          label={tr('desktop.keepKeyScreenshots')}
          help={tr('desktop.localReviewManual')}
          htmlFor="setting-screenshots"
        >
          <input
            type="checkbox"
            id="setting-screenshots"
            aria-label={tr('desktop.keepKeyScreenshots')}
            checked={screenshots}
            onChange={(event) => {
              setScreenshots(event.target.checked);
              void save({ saveScreenshots: event.target.checked });
            }}
          />
        </Row>
        <Row
          label={tr('desktop.keepHistoryScreenshots')}
          help={tr('desktop.expiredScreenshotsRemoved')}
          htmlFor="setting-screenshotdays"
        >
          <select
            id="setting-screenshotdays"
            aria-label={tr('desktop.keepHistoryScreenshots')}
            value={retentionDays}
            onChange={(event) => {
              setRetentionDays(event.target.value);
              void screenshotDays(Number(event.target.value));
            }}
          >
            {[0, 1, 7, 30, 90].map((days) => (
              <option value={days} key={days}>
                {days ? tr('desktop.days', { p0: days }) : tr('desktop.untilManuallyCleared')}
              </option>
            ))}
          </select>
        </Row>
        <div className="settings-save-status">
          <span id="task-settings-status" className={`save-status ${failure ? 'error' : ''}`} role="status">
            {failure || (saving ? tr('common.saving') : '')}
          </span>
          <Button
            label={tr('desktop.retry')}
            variant="link"
            data-testid="retryTaskSettings"
            hidden={!failure}
            onClick={() => void save({ saveScreenshots: screenshots })}
          />
        </div>
      </section>
      <h2 className="settings-group-title" id="settings-records">
        {tr('desktop.settingsRecords')}
      </h2>
      <section className="settings-group" aria-labelledby="settings-records">
        <Row label={tr('desktop.archivedConversations')}>
          <div className="actions">
            <Button
              label={tr('desktop.manage')}
              className="small"
              data-testid="manageArchived"
              onClick={() => {
                useUiStore.getState().setUi({ historyArchived: true, historyPage: 0 });
                void host.navigate('history');
              }}
            />
            <Button
              label={tr('desktop.clear')}
              variant="danger quiet small"
              data-testid="cleanArchived"
              onClick={() => void cleanArchived()}
            />
          </div>
        </Row>
        <Row label={tr('desktop.localData')} help={tr('desktop.conversationsSettingsAttachments')}>
          <Button
            label={tr('common.openFolder')}
            className="small"
            data-testid="openData"
            onClick={() => void host.invoke('app.data')}
          />
        </Row>
        <Row label={tr('desktop.experienceLibrary')}>
          <Button
            label={tr('desktop.manage')}
            icon="arrow"
            className="small"
            data-testid="openAppExperiences"
            onClick={() => void host.navigate('app-experiences').catch((error) => host.reportError(error))}
          />
        </Row>
      </section>
      <section className="settings-group settings-privacy">
        <h2>{tr('desktop.privacyLocalData')}</h2>
        <p>{tr('desktop.messagesRequiredPhone')}</p>
        <p>
          {snapshot.distribution?.edition === 'microsoft-store'
            ? tr('desktop.storeBackupBeforeReset')
            : tr('desktop.uninstallingKeepsConversations')}
        </p>
        {snapshot.dataSharing?.required ? (
          <Row
            label={tr('desktop.dataSharingTitle')}
            help={
              snapshot.dataSharing.accepted
                ? tr('desktop.dataSharingAccepted')
                : tr('desktop.dataSharingNotAccepted')
            }
          >
            <div className="actions wrap">
              <Button
                label={tr('desktop.dataSharingReview')}
                className="small"
                data-testid="reviewDataSharing"
                onClick={() => void host.ensureDataSharing(true)}
              />
              {snapshot.dataSharing.hasGrants ? (
                <Button
                  label={tr('desktop.dataSharingRevokeAll')}
                  variant="danger quiet small"
                  data-testid="revokeDataSharing"
                  onClick={() => {
                    void (async () => {
                      if (
                        !(await host.confirm(
                          tr('desktop.dataSharingRevokeTitle'),
                          tr('desktop.dataSharingRevokeBody'),
                          tr('desktop.dataSharingRevoke'),
                          true,
                        ))
                      )
                        return;
                      try {
                        await host.invoke('privacy.revoke');
                        await host.refresh();
                      } catch (cause) {
                        host.reportError(cause);
                      }
                    })();
                  }}
                />
              ) : null}
            </div>
          </Row>
        ) : null}
        <p className="muted">
          {tr('desktop.privacyRevisionInfo', {
            p0: snapshot.distribution?.privacyRevision || releaseInfo.privacyRevision,
          })}
        </p>
        <div className="actions wrap">
          <Button
            label={tr('desktop.privacyPolicy')}
            icon="info"
            variant="quiet small"
            data-testid="privacyPolicy"
            onClick={() =>
              snapshot.distribution?.edition === 'microsoft-store'
                ? host.openPrivacyPolicy()
                : void host.invoke('app.openSite', { path: '/privacy/', locale: getLocale() })
            }
          />
          <Button
            label={tr('desktop.support')}
            icon="help"
            variant="quiet small"
            onClick={() => void host.invoke('app.openSite', { path: '/support/', locale: getLocale() })}
          />
          {snapshot.distribution?.edition === 'microsoft-store' ? (
            <Button
              label={tr('desktop.reportAIContent')}
              variant="quiet small"
              data-testid="reportAI"
              onClick={() => host.openReportAI()}
            />
          ) : null}
        </div>
      </section>
    </>
  );
}

function DiagnosticsSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot)!;
  const [diagnostic, setDiagnostic] = useState<any>(null);
  const [logQuery, setLogQuery] = useState('');
  const [logComponent, setLogComponent] = useState('');
  const [logPaused, setLogPaused] = useState(false);
  const [logDays, setLogDays] = useLocal(String(snapshot.settings.logDays));
  const [cacheOpen, setCacheOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportTasks, setExportTasks] = useState(false);
  const [exportImages, setExportImages] = useState(false);
  const components = [...new Set(snapshot.logs.map((log: any) => log.component))] as string[];
  const logs = snapshot.logs.filter(
    (log: any) =>
      (!logComponent || log.component === logComponent) &&
      (!logQuery || log.message.toLowerCase().includes(logQuery.toLowerCase())),
  );
  const onlinePhones = snapshot.devices.filter(
    (device: any) => device.state === 'device' && !snapshot.settings.excludedDevices?.includes(device.serial),
  ).length;
  const selectedModel = snapshot.models.find((model: any) => model.id === snapshot.selectedModel);
  async function checkEnvironment() {
    setDiagnostic(await host.invoke('diagnostics'));
  }
  async function exportDiagnostics() {
    const result = await host.invoke('app.exportDiagnostics', {
      tasks: exportTasks,
      screenshots: exportImages,
    });
    setExportOpen(false);
    if (!result.canceled) host.toast(tr('desktop.diagnosticsExported'));
  }
  return (
    <>
      <div className="section-head">
        <h1>{tr('desktop.diagnostics')}</h1>
        <Button
          label={tr('desktop.exportDiagnostics')}
          icon="download"
          className="small"
          data-testid="exportDiagnostics"
          onClick={() => setExportOpen(true)}
        />
      </div>
      <section className="settings-group">
        <dl className="facts">
          <dt>{tr('desktop.runtimeService')}</dt>
          <dd>
            <StatusBadge status={snapshot.service.status} />
          </dd>
          <dt>{tr('desktop.currentModel')}</dt>
          <dd>{friendlyModel(selectedModel)}</dd>
          <dt>{tr('desktop.connectedPhones')}</dt>
          <dd>{tr('desktop.message', { p0: onlinePhones })}</dd>
          <dt>{tr('desktop.lastChecked')}</dt>
          <dd>{formatTime(diagnostic?.time, true)}</dd>
        </dl>
        {snapshot.service.error ? <div className="notice error">{snapshot.service.error}</div> : null}
        <div className="actions wrap">
          <Button
            label={tr('desktop.checkEnvironment')}
            icon="refresh"
            className="small"
            data-testid="checkEnvironment"
            onClick={() => void checkEnvironment()}
          />
          <Button
            label={tr('desktop.copyDiagnosticSummary')}
            icon="copy"
            variant="quiet small"
            data-testid="copyDiagnostics"
            onClick={() =>
              void (async () => {
                const data = diagnostic || (await host.invoke('diagnostics'));
                setDiagnostic(data);
                await host.invoke('app.copy', { text: JSON.stringify(data, null, 2) });
                host.toast(tr('desktop.diagnosticSummaryCopied'));
              })()
            }
          />
        </div>
      </section>
      <EnvironmentSection snapshot={snapshot} diagnostic={diagnostic} />
      <details className="advanced-section" data-detail="log-maintenance">
        <summary>
          {tr('desktop.logsMaintenance')}
          <Icon name="chevron" />
        </summary>
        <Row label={tr('desktop.diagnosticLogRetention')} htmlFor="setting-logdays">
          <select
            id="setting-logdays"
            aria-label={tr('desktop.logRetention')}
            value={logDays}
            onChange={(event) => {
              setLogDays(event.target.value);
              void (async () => {
                await host.invoke('settings.save', { logDays: Number(event.target.value) });
                await host.refresh();
              })();
            }}
          >
            {[7, 14, 30].map((days) => (
              <option value={days} key={days}>
                {tr('desktop.days', { p0: days })}
              </option>
            ))}
          </select>
        </Row>
        <Row label={tr('desktop.olderDiagnosticLogs')} help={tr('desktop.activeConnectionLogs')}>
          <Button
            label={tr('desktop.clear')}
            className="small"
            onClick={() =>
              void (async () => {
                if (
                  await host.confirm(
                    tr('desktop.clearDiagnosticLogs'),
                    tr('desktop.removeClosedDiagnostic'),
                    tr('desktop.clearLogs'),
                    true,
                  )
                ) {
                  await host.invoke('data.cleanLogs');
                  host.toast(tr('desktop.olderDiagnosticLogsCleared'));
                }
              })()
            }
          />
        </Row>
        <Row label={tr('desktop.interfaceCache')}>
          <Button label={tr('desktop.checkCache')} className="small" onClick={() => setCacheOpen(true)} />
        </Row>
      </details>
      <section className="plain-section">
        <div className="section-head">
          <h2>{tr('desktop.recentLogs')}</h2>
          <div className="actions">
            <IconButton
              label={logPaused ? tr('desktop.resumeScrolling') : tr('desktop.pauseScrolling')}
              icon={logPaused ? 'play' : 'pause'}
              onClick={() => setLogPaused(!logPaused)}
            />
            <IconButton
              label={tr('desktop.refreshLogs')}
              icon="refresh"
              data-testid="refreshLogs"
              onClick={() => void host.refresh()}
            />
            <IconButton
              label={tr('desktop.copyLogs')}
              icon="copy"
              data-testid="copyLogs"
              onClick={() =>
                void (async () => {
                  await host.invoke('app.copy', {
                    text: logs.map((log: any) => `[${log.component}] ${log.message}`).join('\n'),
                  });
                  host.toast(tr('desktop.logsCopied'));
                })()
              }
            />
          </div>
        </div>
        <div className="filters">
          <div className="searchbox">
            <Icon name="search" />
            <input
              id="log-search"
              value={logQuery}
              onChange={(event) => setLogQuery(event.target.value)}
              placeholder={tr('desktop.searchRedactedLogs')}
              aria-label={tr('desktop.searchLogs')}
            />
          </div>
          <select
            id="log-component"
            aria-label={tr('desktop.logComponent')}
            value={logComponent}
            onChange={(event) => setLogComponent(event.target.value)}
          >
            <option value="">{tr('desktop.allComponents')}</option>
            {components.map((component) => (
              <option value={component} key={component}>
                {component}
              </option>
            ))}
          </select>
          {logQuery || logComponent ? (
            <Button
              label={tr('desktop.clear2')}
              variant="quiet small"
              data-testid="clearLogsFilter"
              onClick={() => {
                setLogQuery('');
                setLogComponent('');
              }}
            />
          ) : null}
        </div>
        <div className="logs" data-scroll="logs">
          {logs.length ? (
            logs.map((log: any, index: number) => (
              <div className="log-line" key={`${log.time}-${index}`}>
                <time>{formatTime(log.time)}</time> <span>[{log.component}]</span> {log.message}
              </div>
            ))
          ) : (
            <p className="muted">{tr('desktop.matchingLogs')}</p>
          )}
        </div>
      </section>
      <ExportDiagnostics
        open={exportOpen}
        tasks={exportTasks}
        images={exportImages}
        onTasks={setExportTasks}
        onImages={setExportImages}
        onClose={() => setExportOpen(false)}
        onExport={() => void exportDiagnostics()}
      />
      <CacheDialog open={cacheOpen} onClose={() => setCacheOpen(false)} />
    </>
  );
}

type ComponentPathsDraft = { adb: string; scrcpy: string };

function EnvironmentSection({ snapshot, diagnostic }: { snapshot: any; diagnostic: any }) {
  const host = useHost();
  const { draft, setDraft, clearSavedDraft } = useSettingsDraft<ComponentPathsDraft>('diagnostics');
  const savedPaths = { adb: snapshot.settings.adbPath || '', scrcpy: snapshot.settings.scrcpyPath || '' };
  const current = draft || savedPaths;
  const { adb, scrcpy } = current;
  const dirty = adb.trim() !== savedPaths.adb || scrcpy.trim() !== savedPaths.scrcpy;
  const saveInFlight = useRef<Promise<void> | null>(null);
  const [saving, setSaving] = useState(false);
  const [pathError, setPathError] = useState('');
  const [serviceBusy, setServiceBusy] = useState(false);
  const [autostart, setAutostart] = useLocal(!!snapshot.settings.autoStart);
  const [repair, setRepair] = useState<string | null>(null);
  const components = diagnostic?.components || [];
  function editPaths(patch: Partial<ComponentPathsDraft>) {
    setDraft({ ...current, ...patch });
    setPathError('');
  }
  function save(onLeave = false) {
    if (saveInFlight.current) return saveInFlight.current;
    if (!draft || !dirty) {
      if (draft) clearSavedDraft(draft);
      return Promise.resolve();
    }
    setSaving(true);
    setPathError('');
    saveInFlight.current = host
      .invoke('settings.paths.save', {
        ...(adb.trim() !== savedPaths.adb ? { adbPath: adb } : {}),
        ...(scrcpy.trim() !== savedPaths.scrcpy ? { scrcpyPath: scrcpy } : {}),
      })
      .then(async () => {
        await host.refresh();
        clearSavedDraft(draft);
        host.toast(tr('desktop.pathsSavedRestart'));
      })
      .catch((cause) => {
        setPathError(errorDetail(cause) || tr('desktop.settingsSavedRetry'));
        if (onLeave) host.toast(tr('desktop.settingsDraftKept'));
      })
      .finally(() => {
        saveInFlight.current = null;
        setSaving(false);
      });
    return saveInFlight.current;
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    host.registerSettingsSave('diagnostics', () => saveRef.current(true));
    return () => host.registerSettingsSave('diagnostics', null);
  }, [host]);
  async function changeService(action: 'start' | 'stop' | 'restart') {
    if (serviceBusy) return;
    setServiceBusy(true);
    try {
      const method = `service.${action}`;
      if (
        action === 'stop' &&
        !(await host.confirm(
          tr('desktop.stopRuntimeService'),
          tr('desktop.stopsPhoneOperationsDisconnects'),
          tr('desktop.stopService'),
        ))
      )
        return;
      const result = await host.invoke(method);
      if (result?.confirmationRequired) {
        if (
          !(await host.confirm(
            tr('desktop.restartRuntimeService'),
            tr('desktop.stopsPhoneOperationsDisconnects'),
            tr('desktop.restart'),
          ))
        )
          return;
        await host.invoke(method, { confirmed: true });
      }
      await host.refresh();
    } catch (error) {
      host.reportError(error);
    } finally {
      setServiceBusy(false);
    }
  }
  return (
    <>
      {components.length ? (
        <section className="settings-group">
          <h2>{tr('desktop.components')}</h2>
          {components.map((component: any) => (
            <div className="component-row" key={component.name}>
              <span className={`status-dot ${component.ok ? 'ready' : 'failed'}`} />
              <strong>{component.name}</strong>
              <span className="component-detail">{component.detail}</span>
              {!component.ok ? (
                <Button
                  label={tr('desktop.repair')}
                  className="small"
                  onClick={() => setRepair(component.name)}
                />
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      <details className="advanced-section" data-detail="environment-paths" open={dirty || undefined}>
        <summary>
          {tr('desktop.componentPaths')}
          <Icon name="chevron" />
        </summary>
        <p className="muted">{tr('desktop.leaveBlankUse')}</p>
        <div className="field">
          <label htmlFor="setting-adb">ADB</label>
          <div className="inline">
            <input
              id="setting-adb"
              value={adb}
              placeholder={tr('desktop.useBundledVersion')}
              disabled={saving}
              onChange={(event) => editPaths({ adb: event.target.value })}
            />
            <div className="actions">
              <Button
                label={tr('desktop.choose')}
                data-testid="pickAdb"
                disabled={saving}
                onClick={() =>
                  void (async () => {
                    const path = await host.invoke('app.path', { kind: 'adb' });
                    if (path) editPaths({ adb: path });
                  })()
                }
              />
              <Button
                label={tr('desktop.reset')}
                variant="quiet"
                disabled={saving}
                onClick={() => editPaths({ adb: '' })}
              />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor="setting-scrcpy">scrcpy</label>
          <div className="inline">
            <input
              id="setting-scrcpy"
              value={scrcpy}
              placeholder={tr('desktop.useBundledVersion')}
              disabled={saving}
              onChange={(event) => editPaths({ scrcpy: event.target.value })}
            />
            <div className="actions">
              <Button
                label={tr('desktop.choose')}
                data-testid="pickScrcpy"
                disabled={saving}
                onClick={() =>
                  void (async () => {
                    const path = await host.invoke('app.path', { kind: 'scrcpy' });
                    if (path) editPaths({ scrcpy: path });
                  })()
                }
              />
              <Button
                label={tr('desktop.reset')}
                variant="quiet"
                disabled={saving}
                onClick={() => editPaths({ scrcpy: '' })}
              />
            </div>
          </div>
        </div>
        <div className="save-bar">
          <Button
            label={tr('desktop.savePaths')}
            variant="primary"
            data-testid="saveEnvironment"
            disabled={saving || !dirty}
            onClick={() => void save()}
          />
          <Button
            label={tr('desktop.discardChanges')}
            variant="quiet"
            disabled={saving || !dirty}
            onClick={() => {
              setDraft();
              setPathError('');
            }}
          />
        </div>
        {pathError ? (
          <p className="save-status error" role="alert">
            {pathError}
          </p>
        ) : null}
      </details>
      <details className="advanced-section" data-detail="service-tools">
        <summary>
          {tr('desktop.runtimeService')}
          <Icon name="chevron" />
        </summary>
        <Row label={tr('desktop.startServiceApp')} htmlFor="setting-autostart">
          <input
            type="checkbox"
            id="setting-autostart"
            aria-label={tr('desktop.startServiceApp')}
            checked={autostart}
            onChange={(event) => {
              setAutostart(event.target.checked);
              void (async () => {
                await host.invoke('settings.save', { autoStart: event.target.checked });
                await host.refresh();
              })();
            }}
          />
        </Row>
        <div className="actions wrap">
          <Button
            label={snapshot.service.status === 'ready' ? tr('desktop.running') : tr('desktop.startService')}
            icon="play"
            className="small"
            disabled={serviceBusy || ['ready', 'starting'].includes(snapshot.service.status)}
            onClick={() => void changeService('start')}
          />
          <Button
            label={tr('common.stop')}
            icon="stop"
            className="small"
            disabled={serviceBusy || snapshot.service.status === 'stopped'}
            onClick={() => void changeService('stop')}
          />
          <Button
            label={tr('desktop.restart')}
            icon="refresh"
            variant="quiet small"
            data-testid="restartService"
            disabled={serviceBusy}
            onClick={() => void changeService('restart')}
          />
        </div>
      </details>
      <Dialog
        open={!!repair}
        onOpenChange={(open) => (!open ? setRepair(null) : undefined)}
        title={tr('desktop.repairRuntimeComponent')}
        closeLabel={tr('desktop.closeDialog')}
        footer={<Button label={tr('common.close')} onClick={() => setRepair(null)} />}
      >
        <p>{tr('desktop.missingCannotRun', { p0: repair })}</p>
        <p>{tr('desktop.versionDownloadUnverified')}</p>
      </Dialog>
    </>
  );
}

function HelpSection() {
  const [query, setQuery] = useState('');
  const topics = [
    ['send', tr('desktop.sendMessage'), tr('desktop.openNewConversation')],
    ['device', tr('common.connectPhone'), tr('desktop.connectPhoneData')],
    ['manual', tr('desktop.controlPhoneMyself2'), tr('desktop.takeOpenPhone')],
    ['wechat', tr('common.wechat'), tr('desktop.openWechatChannels')],
    ['rules', tr('desktop.actionApproval'), tr('desktop.finishSignPayment')],
    ['capabilities', tr('desktop.multiplePhones'), tr('desktop.appChoosesPhone')],
    ['result', tr('desktop.seeResults'), tr('desktop.seeResultConversation')],
  ];
  const needle = query.trim().toLocaleLowerCase(getLocale());
  const matches = (heading: string, text: string) =>
    (heading + text).toLocaleLowerCase(getLocale()).includes(needle);
  return (
    <>
      <h1>{tr('desktop.help')}</h1>
      <div className="settings-help">
        <div className="searchbox">
          <Icon name="search" />
          <input
            id="help-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-controls="help-content"
            aria-label={tr('desktop.searchHelp')}
            placeholder={tr('desktop.searchHelp')}
          />
        </div>
        <div id="help-content" className="help-body">
          {topics.map(([id, heading, text]) => (
            <section
              className="help-section"
              aria-labelledby={`help-topic-${id}`}
              hidden={!matches(heading, text)}
              key={id}
            >
              <h2 id={`help-topic-${id}`} tabIndex={-1}>
                {heading}
              </h2>
              <p>{text}</p>
            </section>
          ))}
        </div>
        <p
          id="help-empty"
          className="muted"
          role="status"
          hidden={topics.some(([, heading, text]) => matches(heading, text))}
        >
          {tr('desktop.matchingHelpFound')}
        </p>
      </div>
    </>
  );
}

function AppUpdatesSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot)!;
  const update = useHostStore((state) => state.appUpdate);
  const [restarting, setRestarting] = useState(false);
  const status =
    update?.status ?? (snapshot.distribution?.edition === 'microsoft-store' ? 'store' : 'manual');
  const version = { p0: update?.version ?? '' };
  const messages = {
    manual: tr('desktop.appUpdateManual'),
    store: tr('desktop.appUpdateStore'),
    idle: tr('desktop.appUpdateAutomatic'),
    checking: tr('desktop.appUpdateChecking'),
    current: tr('desktop.haveLatestRelease'),
    downloading: tr('desktop.appUpdateDownloading', version),
    ready: tr('desktop.appUpdateReady', version),
    installing: tr('desktop.appUpdateInstalling'),
    error: tr('desktop.appUpdateFailed'),
  };
  const busy =
    snapshot.manual ||
    snapshot.hostDisconnected ||
    snapshot.tasks?.some((task: { status: string }) => !terminalStatuses.has(task.status));
  const external = status === 'store' || status === 'manual';
  const ready = status === 'ready';
  async function runUpdateAction() {
    if (external) await host.invoke('app.openReleases');
    else if (ready) {
      setRestarting(true);
      try {
        await host.installUpdate();
      } finally {
        setRestarting(false);
      }
    } else await host.invoke('app.checkUpdates');
  }
  return (
    <section className="settings-group app-updates" aria-labelledby="app-updates-heading">
      <div className="setting-row about-row">
        <div>
          <h2 id="app-updates-heading">{tr('desktop.appUpdates')}</h2>
          <p role="status" data-testid="app-update-status">
            {messages[status]}
          </p>
          {status === 'downloading' ? (
            <div className="app-update-progress">
              <progress max={100} value={update?.progress} aria-label={messages.downloading} />
              {update?.progress !== undefined ? <span aria-hidden="true">{update.progress}%</span> : null}
            </div>
          ) : null}
          {ready && busy ? <p>{tr('desktop.appUpdateBusy')}</p> : null}
        </div>
        <div className="actions about-actions">
          <Button
            label={
              ready
                ? tr('desktop.appUpdateRestart')
                : status === 'manual'
                  ? tr('desktop.openReleasesPage')
                  : tr('desktop.checkUpdates')
            }
            icon="refresh"
            variant="primary"
            data-testid={ready ? 'installUpdate' : 'checkUpdates'}
            disabled={
              restarting || ['checking', 'downloading', 'installing'].includes(status) || (ready && busy)
            }
            onClick={() => void runUpdateAction().catch(host.reportError)}
          />
        </div>
      </div>
    </section>
  );
}

function AboutSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot)!;
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [licenses, setLicenses] = useState('');
  const status = host.platform === 'darwin' ? releaseInfo.mac.status : releaseInfo.windows.status;
  const platformStatus =
    status === 'coming-soon'
      ? tr('desktop.releaseWindowsComingSoon')
      : status === 'preview'
        ? tr('desktop.releaseMacPreview')
        : tr('desktop.releaseAvailable');
  const openSite = (path: string) => void host.invoke('app.openSite', { path, locale: getLocale() });
  return (
    <>
      <h1>{tr('desktop.about')}</h1>
      <header className="about-summary">
        <div className="about-logo">
          <div className="brand-mark">
            <img src="../resources/icon.png" alt="" draggable={false} />
          </div>
          <div className="about-identity">
            <h2>
              <img
                className="brand-wordmark"
                src="../resources/wordmark.png"
                alt="OPENBAKA"
                draggable={false}
              />
            </h2>
            <p className="about-version">
              {tr('desktop.desktop', {
                p0: snapshot.appVersion || '—',
                p1: host.platform === 'darwin' ? 'macOS' : 'Windows',
              })}
            </p>
            <div className="about-metadata muted">
              {snapshot.buildId ? <span>{tr('desktop.build', { p0: snapshot.buildId })}</span> : null}
              <span>{platformStatus}</span>
              <span>{tr('desktop.privacyRevisionInfo', { p0: releaseInfo.privacyRevision })}</span>
            </div>
          </div>
        </div>
        <div className="actions about-actions">
          <Button
            label={tr('desktop.copyVersionInformation')}
            icon="copy"
            data-testid="copyVersion"
            onClick={() =>
              void (async () => {
                await host.invoke('app.copy', {
                  text:
                    tr('desktop.kakabakaDsh0', { p0: snapshot.appVersion || '—', p1: host.platform }) +
                    (snapshot.buildId ? '\n' + tr('desktop.build', { p0: snapshot.buildId }) : ''),
                });
                host.toast(tr('desktop.versionInformationCopied'));
              })()
            }
          />
        </div>
      </header>
      <AppUpdatesSection />
      <div className="settings-group">
        <div className="setting-row about-row">
          <h2>{tr('desktop.about.websiteDownloads')}</h2>
          <div className="actions about-actions">
            <Button label={tr('desktop.getPreview')} icon="download" onClick={() => openSite('/download/')} />
            <Button label={tr('desktop.officialWebsite')} icon="network" onClick={() => openSite('/')} />
            <Button
              label={tr('desktop.releaseNotes')}
              icon="refresh"
              onClick={() => void host.invoke('app.openReleases')}
            />
          </div>
        </div>
        <div className="setting-row about-row">
          <h2>{tr('desktop.about.helpSupport')}</h2>
          <div className="actions about-actions">
            <Button
              label={tr('desktop.help')}
              icon="help"
              data-testid="help"
              onClick={() => void host.navigate('settings', 'help')}
            />
            <Button label={tr('desktop.support')} icon="help" onClick={() => openSite('/support/')} />
            <Button
              label={tr('desktop.remoteSharingHelp')}
              icon="phone"
              onClick={() => openSite('/docs/remote/')}
            />
          </div>
        </div>
        <div className="setting-row about-row">
          <h2>{tr('desktop.about.privacyLicenses')}</h2>
          <div className="actions about-actions">
            <Button label={tr('desktop.privacyPolicy')} icon="info" onClick={() => openSite('/privacy/')} />
            <Button
              label={tr('desktop.openSourceLicenses')}
              icon="info"
              onClick={() =>
                void (async () => {
                  const result = await host.invoke('data.licenses');
                  setLicenses(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
                  setLicensesOpen(true);
                })()
              }
            />
          </div>
        </div>
      </div>
      <section className="settings-group" aria-labelledby="about-setup-heading">
        <div className="setting-row about-row">
          <div>
            <h2 id="about-setup-heading">{tr('desktop.about.setupGuide')}</h2>
            <p>{tr('desktop.onboarding.reopenDescription')}</p>
          </div>
          <div className="actions about-actions">
            <Button
              label={tr('desktop.onboarding.reopen')}
              icon="play"
              data-testid="onboarding"
              onClick={() => void host.startOnboarding()}
            />
          </div>
        </div>
      </section>
      <Dialog
        open={licensesOpen}
        onOpenChange={setLicensesOpen}
        title={tr('desktop.openSourceLicenses')}
        closeLabel={tr('desktop.closeDialog')}
        footer={<Button label={tr('common.close')} onClick={() => setLicensesOpen(false)} />}
      >
        <pre>{licenses}</pre>
      </Dialog>
    </>
  );
}

function ExportDiagnostics({
  open,
  tasks,
  images,
  onTasks,
  onImages,
  onClose,
  onExport,
}: {
  open: boolean;
  tasks: boolean;
  images: boolean;
  onTasks: (value: boolean) => void;
  onImages: (value: boolean) => void;
  onClose: () => void;
  onExport: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next ? onClose() : undefined)}
      title={tr('desktop.exportDiagnostics')}
      closeLabel={tr('desktop.closeDialog')}
      footer={
        <>
          <Button label={tr('common.cancel')} variant="quiet" onClick={onClose} />
          <Button label={tr('desktop.export')} icon="download" variant="primary" onClick={onExport} />
        </>
      }
    >
      <p>{tr('desktop.includesComponentVersions')}</p>
      <div className="field">
        <label className="check-line">
          <input
            id="diagnostic-tasks"
            type="checkbox"
            checked={tasks}
            onChange={(event) => onTasks(event.target.checked)}
          />
          {tr('desktop.includeMessageText', { p0: '' })}
        </label>
        <label className="check-line">
          <input
            id="diagnostic-images"
            type="checkbox"
            checked={images}
            onChange={(event) => onImages(event.target.checked)}
          />
          {tr('desktop.includeScreenshots', { p0: '' })}
        </label>
      </div>
    </Dialog>
  );
}

function CacheDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const host = useHost();
  const [size, setSize] = useState(0);
  useEffect(() => {
    if (!open) return;
    void host.invoke('app.cache').then((result) => setSize(result.bytes));
  }, [open, host]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next ? onClose() : undefined)}
      title={tr('desktop.interfaceCache')}
      closeLabel={tr('desktop.closeDialog')}
      footer={
        <>
          <Button label={tr('common.close')} onClick={onClose} />
          {size ? (
            <Button
              label={tr('desktop.clearCache')}
              variant="danger"
              onClick={() =>
                void (async () => {
                  const result = await host.invoke('app.cleanCache');
                  setSize(0);
                  host.toast(tr('desktop.freedMb', { p0: (result.freedBytes / 1024 / 1024).toFixed(2) }));
                })()
              }
            />
          ) : null}
        </>
      }
    >
      <p>{tr('desktop.interfaceCacheUses', { p0: (size / 1024 / 1024).toFixed(2) })}</p>
    </Dialog>
  );
}

export function SettingsPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const section = useUiStore((state) => state.section);
  const pageRef = useRef<HTMLDivElement>(null);
  const current = sections().some(([id]) => id === section) ? section : 'general';
  useLayoutEffect(() => {
    if (pageRef.current) pageRef.current.scrollTop = 0;
  }, [current]);
  if (!snapshot) return null;
  const content =
    current === 'general' ? (
      <GeneralSection />
    ) : current === 'models' ? (
      <ModelsSection />
    ) : current === 'network' ? (
      <NetworkSection />
    ) : current === 'data' ? (
      <DataSection />
    ) : current === 'diagnostics' ? (
      <DiagnosticsSection />
    ) : current === 'help' ? (
      <HelpSection />
    ) : (
      <AboutSection />
    );
  return (
    <div ref={pageRef} className="page settings-page" data-scroll="settings">
      <div className="settings-layout">
        <SettingsSectionPicker compact />
        <nav className="settings-nav" aria-label={tr('desktop.settingsSections')}>
          {sections().map(([id, label, glyph]) => (
            <Button
              key={id}
              label={label}
              icon={glyph}
              variant={current === id ? 'active' : ''}
              data-testid={`settings:${id}`}
              aria-current={current === id ? 'page' : 'false'}
              onClick={() => {
                if (id === 'help') {
                  void host
                    .invoke('app.openSite', { path: '/docs/', locale: getLocale() })
                    .catch((error) => host.reportError(error));
                  return;
                }
                void host.navigate('settings', id);
              }}
            />
          ))}
        </nav>
        <section
          className="settings-content"
          aria-label={sections().find(([id]) => id === current)?.[1] || tr('desktop.general')}
        >
          {content}
        </section>
      </div>
    </div>
  );
}
