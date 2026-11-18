import { useEffect, useRef, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { deviceName } from '../lib/helpers.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { Button, IconButton } from './button.js';
import { Dialog } from './dialog.js';
import { Icon } from './icon.js';

const saveErrorText = (error: any) => {
  const raw = String(error?.message || '');
  return (
    [
      tr('common.enter416'),
      tr('common.enter464'),
      tr('common.enterPhonesScreenLock'),
      tr('common.connectAuthorizePhone'),
      tr('common.verifyPhonesIdentity'),
    ].find((message) => raw.includes(message)) || tr('common.unlockSettingsWerent')
  );
};

export function DeviceDetails() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const request = useUiStore((state) => state.deviceDetails);
  const setUi = useUiStore((state) => state.setUi);
  const serial = request?.serial || '';
  const livePhone = snapshot?.devices?.find((entry: any) => entry.serial === serial);
  const [knownPhone, setKnownPhone] = useState<any>(null);
  const online = livePhone?.state === 'device';
  const saved = snapshot?.deviceUnlocks?.[serial] || {};
  const [password, setPassword] = useState('');
  const [kind, setKind] = useState(saved.kind === 'password' ? 'password' : 'pin');
  const [revealed, setRevealed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });
  const [pending, setPending] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [alias, setAlias] = useState('');
  const [message, setMessage] = useState('');
  const [facts, setFacts] = useState<{ label: string; value: string }[]>([]);
  const [lockState, setLockState] = useState(tr('desktop.devices.stateUnknown'));
  const [inputMethod, setInputMethod] = useState('');
  const [displayInfo, setDisplayInfo] = useState('');
  const passwordRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef<HTMLDivElement>(null);
  const name = snapshot ? deviceName(snapshot, serial) : serial;
  const excluded = snapshot?.settings?.excludedDevices?.includes(serial);
  const busyTask = (snapshot?.tasks || []).some(
    (task: any) =>
      !['completed', 'failed', 'canceled', 'interrupted'].includes(task.status) &&
      task.devices?.deviceIds?.includes(serial),
  );

  useEffect(() => {
    if (request && livePhone) setKnownPhone(livePhone);
  }, [request, livePhone]);

  useEffect(() => {
    if (!request) return;
    setPassword('');
    setKind(saved.kind === 'password' ? 'password' : 'pin');
    setRevealed(false);
    setSaving(false);
    setChecking(false);
    setFeedback({ text: '', error: false });
    setPending(false);
    setRenaming(false);
    setAlias(snapshot?.settings?.aliases?.[serial] || name);
    setFacts([]);
    setLockState(tr('desktop.devices.stateUnknown'));
    setInputMethod('');
    setDisplayInfo('');
    setMessage(online ? tr('desktop.devices.checkPhoneStatus') : tr('common.phoneOffline'));
  }, [request, serial]);

  useEffect(() => {
    if (!online) {
      setMessage(tr('common.phoneOffline'));
      setFacts([]);
      setLockState(tr('desktop.devices.stateUnknown'));
    }
  }, [online]);

  useEffect(() => {
    if (!pending) return;
    pendingRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    pendingRef.current?.scrollIntoView({ block: 'nearest' });
  }, [pending]);

  if (!request || !snapshot) return null;
  const phone = livePhone ||
    knownPhone || {
      serial,
      model: serial,
      state: 'offline',
      transport: '',
    };

  async function check() {
    if (!online || checking) return;
    setChecking(true);
    setMessage(tr('desktop.devices.readingPhoneStatus'));
    try {
      const result = await host.invoke('device.check', { serial });
      setMessage(
        result.checks.every((entry: any) => entry.ok)
          ? tr('desktop.devices.checksPassed')
          : tr('desktop.devices.checksNeedAttention'),
      );
      setFacts([
        {
          label: 'Android',
          value: `${result.status.android || tr('desktop.devices.unknown')} · API ${result.apiLevel || tr('desktop.devices.unknown')}`,
        },
        {
          label: tr('desktop.devices.screen'),
          value: result.size ? `${result.size.width} × ${result.size.height}` : tr('desktop.devices.notRead'),
        },
        {
          label: tr('desktop.devices.physicalScreen'),
          value:
            result.status.screenOff === true
              ? tr('desktop.devices.off')
              : result.status.screenOff === false
                ? tr('desktop.devices.on')
                : tr('desktop.devices.unconfirmed'),
        },
      ]);
      setLockState(
        result.status.locked === true
          ? tr('desktop.devices.needsUnlocking')
          : result.status.locked === false
            ? tr('desktop.devices.unlocked')
            : tr('desktop.devices.stateUnknown'),
      );
      setInputMethod(result.inputMethod || tr('desktop.devices.notRead'));
      setDisplayInfo(
        result.displays.length
          ? result.displays.length + tr('desktop.devices.displaysUsingPrimary')
          : tr('desktop.devices.usingPrimaryDisplay'),
      );
    } catch {
      setMessage(tr('desktop.devices.readStatusCheck'));
    } finally {
      setChecking(false);
    }
  }

  async function save(mode: 'automatic' | 'manual') {
    if (saving || !online) return;
    setSaving(true);
    setFeedback({ text: tr('common.saving'), error: false });
    try {
      const result = await host.invoke('device.unlock.save', {
        serial,
        mode,
        kind,
        password: mode === 'automatic' ? password : '',
      });
      setPassword('');
      setRevealed(false);
      setPending(false);
      setFeedback({ text: '', error: false });
    } catch (cause: any) {
      setFeedback({ text: saveErrorText(cause), error: true });
    } finally {
      setSaving(false);
    }
  }

  async function toggleAvailability() {
    await host.invoke('device.availability', { serial, excluded: !excluded });
    setUi({ deviceDetails: null });
  }

  async function disconnect() {
    if (saving) return;
    setSaving(true);
    setFeedback({ text: '', error: false });
    try {
      const result = await host.invoke('device.disconnect', { serial });
      if (result?.confirmationRequired) {
        if (
          !(await host.confirm(
            tr('common.disconnectWireless'),
            tr('desktop.disconnectWiFiWithTask', { p0: name }),
            tr('common.disconnect'),
          ))
        )
          return;
        await host.invoke('device.disconnect', { serial, confirmed: true });
      }
      await host.refresh();
    } catch (error) {
      setFeedback({ text: saveErrorText(error), error: true });
    } finally {
      setSaving(false);
    }
  }

  async function saveAlias() {
    await host.invoke('device.alias', { serial, name: alias });
    setRenaming(false);
  }

  function requestClose() {
    if (saving) {
      setFeedback({ text: tr('common.saving'), error: false });
      return false;
    }
    if (password) {
      setPending(true);
      return false;
    }
    return true;
  }

  const disabled = saving || !online;

  return (
    <Dialog
      open={!!request}
      onOpenChange={(next) => {
        if (!next && requestClose()) setUi({ deviceDetails: null });
      }}
      title={name}
      type="manageDevice"
      closeLabel={tr('desktop.closeDialog')}
      error={feedback.error ? feedback.text : undefined}
      footer={
        <>
          <div className="device-footer-secondary">
            <Button
              label={
                excluded ? tr('common.allowAssistantAccess') : tr('desktop.devices.pauseAssistantAccess')
              }
              variant="quiet small"
              data-testid="toggleAvailability"
              disabled={saving || busyTask}
              onClick={() => void toggleAvailability()}
            />
            {phone.transport === 'Wi-Fi' ? (
              <Button
                label={tr('common.disconnectWireless')}
                variant="danger quiet small"
                data-testid="disconnectDevice"
                disabled={saving}
                onClick={() => void disconnect()}
              />
            ) : null}
          </div>
          <Button
            label={tr('desktop.devices.viewScreen')}
            icon="eye"
            variant="primary"
            data-testid="inspectPhone"
            disabled={saving || !online}
            onClick={() => {
              setUi({ deviceDetails: null });
              void host.inspectDevice(serial);
            }}
          />
        </>
      }
    >
      <div className="device-overview">
        <span className="device-connection">
          <i className={`status-dot ${online ? 'connected' : 'disconnected'}`} />
          {online
            ? tr('desktop.devices.phoneConnected')
            : phone.state === 'unauthorized'
              ? tr('desktop.devices.unlockPhoneTap')
              : tr('desktop.devices.phoneDisconnectedConnect')}
        </span>
        <div className="actions">
          {renaming ? (
            <>
              <input
                aria-label={tr('desktop.phoneName')}
                value={alias}
                maxLength={30}
                onChange={(event) => setAlias(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void saveAlias();
                  if (event.key === 'Escape') setRenaming(false);
                }}
              />
              <Button
                label={tr('common.save')}
                icon="check"
                className="small"
                data-testid="saveAlias"
                onClick={() => void saveAlias()}
              />
            </>
          ) : (
            <Button
              label={tr('common.rename')}
              icon="edit"
              variant="quiet small"
              data-testid="deviceAlias"
              onClick={() => setRenaming(true)}
            />
          )}
        </div>
      </div>
      <section className="device-lock">
        <h3>{tr('common.screenLockPassword')}</h3>
        <p id="device-unlock-help" className="muted">
          {!online
            ? tr('desktop.devices.connectAuthorizePhone')
            : saved.blocked
              ? tr('desktop.devices.lastUnlockFailed')
              : saved.hasPassword
                ? tr('desktop.devices.unlockAutomaticallyAssistant')
                : tr('desktop.devices.savePasscodePhone')}
        </p>
        <div className="device-password-fields">
          <div className="field">
            <label htmlFor="device-lock-kind">{tr('common.screenLockType')}</label>
            <select
              id="device-lock-kind"
              value={kind}
              disabled={disabled}
              onChange={(event) => {
                setKind(event.target.value);
                setRevealed(false);
                setFeedback({ text: '', error: false });
              }}
            >
              <option value="pin">{tr('common.pin')}</option>
              <option value="password">{tr('common.password')}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="device-lock-password">
              {tr(kind === 'pin' ? 'common.pin' : 'common.password')}
            </label>
            <div className="device-password-input">
              <input
                ref={passwordRef}
                id="device-lock-password"
                type={revealed ? 'text' : 'password'}
                autoComplete="new-password"
                spellCheck={false}
                maxLength={64}
                inputMode={kind === 'pin' ? 'numeric' : 'text'}
                aria-describedby="device-unlock-help device-unlock-status"
                value={password}
                disabled={disabled}
                placeholder={
                  saved.hasPassword && !saved.blocked && saved.kind === kind
                    ? tr('common.encryptedPasswordSaved')
                    : tr('common.enterPhonesScreen')
                }
                onChange={(event) => {
                  setPassword(event.target.value);
                  setPending(false);
                  setFeedback({ text: '', error: false });
                }}
              />
              <IconButton
                label={revealed ? tr('common.hidePassword') : tr('common.showPassword')}
                icon="eye"
                aria-pressed={revealed}
                data-testid="device:reveal"
                disabled={disabled}
                onClick={() => setRevealed(!revealed)}
              />
            </div>
          </div>
        </div>
        <div className="device-password-actions">
          <span id="device-unlock-saved" className="muted">
            {saved.blocked
              ? tr('desktop.devices.autoUnlockPaused')
              : saved.hasPassword
                ? tr('desktop.devices.autoUnlockEnabled')
                : tr('desktop.devices.passwordSaved')}
          </span>
          <div className="actions">
            <Button
              label={tr('desktop.devices.removePassword')}
              variant="quiet small"
              data-testid="device:remove"
              hidden={!saved.hasPassword}
              disabled={disabled}
              onClick={() => void save('manual')}
            />
            <Button
              label={tr('common.savePassword')}
              className="small"
              data-testid="device:save"
              disabled={disabled || !password}
              onClick={() => void save('automatic')}
            />
          </div>
        </div>
        <p
          id="device-unlock-status"
          className={`device-unlock-feedback${feedback.error ? ' error' : ''}`}
          role={feedback.error ? 'alert' : 'status'}
        >
          {feedback.text}
        </p>
        <p className="device-private muted">{tr('desktop.devices.storedEncryptedComputer')}</p>
        <div id="device-pending-action" ref={pendingRef} className="device-pending-action" hidden={!pending}>
          {pending ? (
            <>
              <p>{tr('desktop.devices.lockScreenPassword')}</p>
              <div className="actions">
                <Button
                  label={tr('common.keepEditing')}
                  className="small"
                  data-testid="device:stay"
                  onClick={() => {
                    setPending(false);
                    passwordRef.current?.focus();
                  }}
                />
                <Button
                  label={tr('desktop.devices.discardInput')}
                  className="small"
                  data-testid="device:discard"
                  onClick={() => {
                    setPassword('');
                    setPending(false);
                    setRevealed(false);
                    setUi({ deviceDetails: null });
                  }}
                />
              </div>
            </>
          ) : null}
        </div>
      </section>
      <details
        id="device-technical"
        className="device-technical"
        onToggle={(event) => {
          if (event.currentTarget.open) void check();
        }}
      >
        <summary>
          {tr('desktop.devices.phoneDetails')}
          <Icon name="chevron" />
        </summary>
        <dl className="device-identity">
          <dt>{tr('desktop.devices.model')}</dt>
          <dd>{phone.model}</dd>
          <dt>{tr('desktop.devices.serialNumber')}</dt>
          <dd className="device-serial">
            <span>{serial}</span>
            <IconButton
              label={tr('desktop.devices.copySerialNumber')}
              icon="copy"
              data-testid="copySerial"
              onClick={() =>
                void (async () => {
                  await host.invoke('app.copy', { text: serial });
                  host.toast(tr('desktop.serialNumberCopied'));
                })()
              }
            />
          </dd>
          <dt>{tr('desktop.devices.lockState')}</dt>
          <dd id="device-lock-state">{lockState}</dd>
        </dl>
        <section className="device-health">
          <p id="device-check-message" className="muted" role="status">
            {message}
          </p>
          <dl id="device-check-facts" className="device-check-facts">
            {facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
          <p id="device-input-method" className="mono">
            {inputMethod}
          </p>
          <p id="device-display-info" className="muted">
            {displayInfo}
          </p>
          <Button
            label={tr('common.checkAgain')}
            icon="refresh"
            variant="quiet small"
            data-testid="checkPhone"
            disabled={saving || checking || !online}
            onClick={() => void check()}
          />
        </section>
      </details>
    </Dialog>
  );
}
