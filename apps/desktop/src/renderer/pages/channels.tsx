import { useEffect, useRef, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { errorDetail, problemMessage } from '../lib/feedback.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { useSettingsDraft } from '../state/settings-drafts.js';
import { Button } from '../components/button.js';
import { Icon } from '../components/icon.js';

function statusLabel(item: any) {
  if (item.available === false) return tr('desktop.channels.availableMac');
  if (item.status === 'connected') return tr('common.connected');
  if (item.status === 'waiting_callback') return tr('desktop.channels.waitingCallback');
  if (
    [
      'connecting',
      'generating',
      'waiting_scan',
      'waiting_confirm',
      'need_verifycode',
      'reconnecting',
    ].includes(item.status)
  )
    return tr('common.connecting');
  return tr('desktop.channels.notConnected');
}

function methodLabel(item: any) {
  if (item.id === 'wecom-app') return tr('desktop.channels.appCredentialsCallback');
  if (item.id === 'wecom') return tr('desktop.channels.scanPhone');
  return '';
}

function ChannelRow({ item }: { item: any }) {
  const host = useHost();
  const name = item.id === 'wechat-clawbot' ? tr('common.wechat') : item.name;
  const method = methodLabel(item);
  return (
    <button
      type="button"
      className="channel-row"
      data-channel-id={item.id}
      data-testid={item.id === 'wechat-clawbot' ? 'nav:wechat' : `nav:channel:${item.id}`}
      onClick={() => void host.navigate(item.id === 'wechat-clawbot' ? 'wechat' : `channel:${item.id}`)}
    >
      <div className="wx-symbol">
        <Icon name={item.id === 'wechat-clawbot' ? 'chat' : 'message'} />
      </div>
      <div className="row-main">
        <strong>{name}</strong>
        {method ? <p>{method}</p> : null}
      </div>
      <span className={`pill channel-status ${item.status === 'connected' ? 'is-connected' : ''}`}>
        {statusLabel(item)}
      </span>
      <Icon name="chevron" />
    </button>
  );
}

export function ChannelsPage() {
  const snapshot = useHostStore((state) => state.snapshot);
  const [query, setQuery] = useState('');
  if (!snapshot) return null;
  const channels = (snapshot.channels || []).filter((item: any) =>
    `${item.id} ${item.name}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const connected = channels.filter((item: any) => item.status === 'connected');
  const other = channels.filter((item: any) => item.status !== 'connected');
  return (
    <div className="page library-page channel-page" data-scroll="channels">
      <h1 className="visually-hidden">{tr('common.channels')}</h1>
      <div className="library-toolbar">
        <div className="searchbox">
          <Icon name="search" />
          <input
            id="channel-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={tr('desktop.channels.searchChannels')}
            placeholder={tr('desktop.channels.searchChannels')}
          />
        </div>
      </div>
      {connected.length ? (
        <section className="channel-group">
          <div className="channel-list library-list">
            {connected.map((item: any) => (
              <ChannelRow key={item.id} item={item} />
            ))}
          </div>
        </section>
      ) : null}
      {other.length ? (
        <section className="channel-group">
          {connected.length ? <h2>{tr('desktop.channels.otherChannels')}</h2> : null}
          <div className="channel-list library-list">
            {other.map((item: any) => (
              <ChannelRow key={item.id} item={item} />
            ))}
          </div>
        </section>
      ) : null}
      {!channels.length ? (
        <div className="empty">
          <Icon name="chat" />
          <h2>{tr('desktop.channels.matchingChannels')}</h2>
          <p>{tr('common.tryKeyword')}</p>
        </div>
      ) : null}
    </div>
  );
}

export function ChannelDetailPage() {
  const snapshot = useHostStore((state) => state.snapshot);
  const page = useUiStore((state) => state.page);
  return snapshot ? <ChannelDetails key={page} id={page.slice(8)} snapshot={snapshot} /> : null;
}

function ChannelDetails({ id, snapshot }: { id: string; snapshot: any }) {
  const host = useHost();
  const { draft, setDraft, clearSavedDraft } = useSettingsDraft<Record<string, string>>(`channel:${id}`);
  const configErrorRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState(false);
  const [busy, setBusy] = useState(false);
  const item = snapshot.channels?.find((entry: any) => entry.id === id);
  useEffect(() => {
    if (!saveError) return;
    configErrorRef.current?.focus({ preventScroll: true });
    configErrorRef.current?.scrollIntoView({ block: 'center' });
  }, [saveError, error]);
  if (!item) {
    return (
      <div className="page narrow-page">
        <h1>{tr('common.channelFound')}</h1>
      </div>
    );
  }
  const fields = item.fields || [];
  const credentials = Object.fromEntries(
    fields.map((field: any) => [field.id, draft?.[field.id] ?? field.value ?? '']),
  );
  const edited = fields.some((field: any) => credentials[field.id] !== (field.value ?? ''));
  const connected = item.status === 'connected';
  const busyStatus = ['connecting', 'generating', 'waiting_scan', 'waiting_confirm', 'reconnecting'].includes(
    item.status,
  );
  const configurable = fields.length > 0 || !!item.callbackUrl;
  const setup = fields.length > 0 && ((!item.bound && !item.qrLogin) || item.status === 'waiting_callback');
  const heading =
    item.available === false
      ? tr('desktop.channels.openKakabakaMac')
      : connected
        ? item.peers?.length
          ? tr('desktop.channels.sendMessagesAuthorized')
          : tr('desktop.channels.accountConnectedChoose')
        : busyStatus
          ? tr('common.connecting')
          : item.status === 'waiting_callback'
            ? tr('desktop.channels.openConnectionSettings')
            : setup
              ? tr('desktop.channels.enterSaveConnection')
              : item.qrLogin && !item.bound
                ? tr('desktop.channels.scanPhoneOnce', { p0: item.name })
                : tr('desktop.channels.connectAccountChoose');

  const invoke = (method: string, args: any = {}) =>
    host.invoke(`channels.${method}`, { channelId: item.id, ...args });

  async function run(action: () => Promise<any>) {
    setBusy(true);
    setError('');
    setSaveError(false);
    try {
      await action();
      await host.refresh();
    } catch (cause: any) {
      setError(problemMessage(cause, 'channel'));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (busy || (item.bound && !edited)) return;
    setBusy(true);
    setError('');
    setSaveError(false);
    try {
      const result = await invoke('saveAndConnect', { credentials });
      if (result?.confirmationRequired) {
        if (
          !(await host.confirm(
            tr('desktop.channels.updateBotCredentials'),
            tr('desktop.channels.updatingStopsOperations'),
            tr('desktop.channels.saveAndConnect'),
          ))
        )
          return;
        await invoke('saveAndConnect', { credentials, confirmed: true });
      }
      if (draft) clearSavedDraft(draft);
      await host.refresh();
    } catch (cause: any) {
      setError(errorDetail(cause));
      setSaveError(true);
    } finally {
      setBusy(false);
    }
  }

  async function login() {
    if (
      item.bound &&
      !(await host.confirm(
        tr('desktop.channels.reconnectScanning'),
        tr('desktop.channels.chooseChatsSend'),
        tr('desktop.channels.continueScanning'),
      ))
    )
      return;
    await run(() => invoke('login'));
  }

  async function remove() {
    if (
      !(await host.confirm(
        tr('desktop.channels.removeAccount'),
        tr('desktop.channels.removingAppStops'),
        tr('desktop.channels.removeAccount'),
        true,
      ))
    )
      return;
    await run(async () => {
      await invoke('remove');
      if (draft) clearSavedDraft(draft);
    });
  }

  async function toggleScreenshot(enabled: boolean) {
    setBusy(true);
    try {
      await invoke('screenshot', { enabled });
      await host.refresh();
    } catch (cause: any) {
      setError(problemMessage(cause, 'channel'));
    } finally {
      setBusy(false);
    }
  }

  async function toggleKeepAwake(enabled: boolean) {
    setBusy(true);
    try {
      await host.invoke('settings.save', { channelKeepAwake: enabled });
      await host.refresh();
    } catch (cause: any) {
      setError(problemMessage(cause, 'channel'));
    } finally {
      setBusy(false);
    }
  }

  const connectionActions =
    item.available === false ? null : (
      <>
        {item.qrLogin && !item.bound ? (
          <Button
            label={tr('common.connectQrCode')}
            icon="chat"
            variant="primary"
            data-testid="channel:login"
            disabled={busy || busyStatus}
            onClick={() => void login()}
          />
        ) : null}
        {!connected &&
        !busyStatus &&
        item.status !== 'waiting_callback' &&
        (item.bound || id === 'imessage') ? (
          <Button
            label={tr('common.connect')}
            icon="refresh"
            variant="primary"
            data-testid="channel:connect"
            disabled={busy}
            onClick={() => void run(() => invoke('connect'))}
          />
        ) : null}
        {busyStatus || item.status === 'waiting_callback' ? (
          <Button
            label={tr('desktop.channels.cancelConnection')}
            variant="quiet"
            data-testid="channel:disconnect"
            disabled={busy}
            onClick={() => void run(() => invoke('disconnect'))}
          />
        ) : null}
      </>
    );
  const hasConnectionActions =
    connectionActions &&
    item.available !== false &&
    ((item.qrLogin && !item.bound) ||
      (!connected &&
        !busyStatus &&
        item.status !== 'waiting_callback' &&
        (item.bound || id === 'imessage')) ||
      busyStatus ||
      item.status === 'waiting_callback');

  return (
    <div className="page library-page channel-page" data-scroll={`channel-${id}`}>
      <h1 className="visually-hidden">{item.name}</h1>
      <section className="channel-account">
        <div className="connection-heading">
          <div className="wx-symbol">
            <Icon name="message" />
          </div>
          <div className="row-main">
            <h2>{item.account || tr('desktop.channels.connectAccount')}</h2>
            <p>{heading}</p>
            {hasConnectionActions ? <div className="actions">{connectionActions}</div> : null}
          </div>
        </div>
        {item.qr && item.qr.startsWith('data:image/') ? (
          <div className="channel-qr">
            <p>{tr('desktop.channels.scanAppPhone')}</p>
            <img
              className="qr"
              src={item.qr}
              alt={tr('desktop.channels.qrCodeConnection', { p0: item.name })}
            />
          </div>
        ) : null}
        {item.error ? (
          <div className="notice error">
            <p>{problemMessage(item.error, 'channel')}</p>
          </div>
        ) : null}
        {error && !saveError ? (
          <div className="channel-connection-error channel-error notice error" role="alert" tabIndex={-1}>
            <p>{problemMessage(error, 'channel')}</p>
          </div>
        ) : null}
      </section>
      {item.available !== false && item.bound ? (
        <section className="channel-preferences" aria-label={tr('common.messages')}>
          {id !== 'imessage' ? (
            <div className="setting-row">
              <div>
                <label htmlFor="channel-screenshot">{tr('common.includeScreenshotResults')}</label>
              </div>
              <input
                type="checkbox"
                id="channel-screenshot"
                aria-label={tr('common.includeScreenshotResults')}
                checked={!!item.screenshot}
                disabled={busy}
                onChange={(event) => void toggleScreenshot(event.target.checked)}
              />
            </div>
          ) : null}
          <div className="setting-row">
            <div>
              <label htmlFor="channel-keepawake">{tr('common.keepComputerAwake')}</label>
            </div>
            <input
              type="checkbox"
              id="channel-keepawake"
              aria-label={tr('common.keepComputerAwake')}
              checked={!!snapshot.settings.channelKeepAwake}
              disabled={busy}
              onChange={(event) => void toggleKeepAwake(event.target.checked)}
            />
          </div>
        </section>
      ) : null}
      {item.available !== false && connected ? (
        <section className="channel-section channel-permissions">
          <h2>{tr('desktop.channels.chatsAllowedSend')}</h2>
          {item.pendingPeers?.length ? <p>{tr('desktop.channels.allowedChatScope')}</p> : null}
          {(item.pendingPeers || []).map((peer: any) => (
            <div className="channel-peer" key={peer.id}>
              <div className="row-main">
                <strong>{peer.label}</strong>
                <p>
                  {peer.group ? tr('desktop.channels.senderGroup') : tr('desktop.channels.directMessage')}
                </p>
              </div>
              <Button
                label={tr('desktop.channels.allowChat')}
                icon="check"
                className="small"
                data-testid="channel:approve"
                disabled={busy}
                onClick={() => void run(() => invoke('approve', { peerId: peer.id, allowed: true }))}
              />
            </div>
          ))}
          {(item.peers || []).map((peer: any) => (
            <div className="channel-peer" key={peer.id}>
              <div className="row-main">
                <strong>{peer.label}</strong>
              </div>
              <Button
                label={tr('desktop.channels.removePermission')}
                variant="danger quiet small"
                data-testid="channel:revoke"
                disabled={busy}
                onClick={() =>
                  void (async () => {
                    if (
                      !(await host.confirm(
                        tr('desktop.channels.revokeConversationPermission'),
                        tr('desktop.channels.revokingAccessStops'),
                        tr('desktop.channels.revokePermission'),
                        true,
                      ))
                    )
                      return;
                    await run(() => invoke('approve', { peerId: peer.id, allowed: false }));
                  })()
                }
              />
            </div>
          ))}
          {!item.peers?.length && !item.pendingPeers?.length ? (
            <p>{tr('desktop.channels.sendTextMessage')}</p>
          ) : null}
        </section>
      ) : null}
      {item.available !== false && configurable ? (
        <details
          className="channel-config"
          data-detail={`channel-config-${id}${setup ? '-setup' : ''}`}
          key={`${id}-${setup}`}
          open={setup || edited || undefined}
        >
          <summary>
            {tr('desktop.channels.connectionSettings')}
            <Icon name="chevron" />
          </summary>
          {item.help ? <p className="muted">{item.help}</p> : null}
          {fields.length ? (
            <form
              id="channel-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (!event.currentTarget.reportValidity()) return;
                void save();
              }}
            >
              <div className="channel-fields">
                {fields.map((field: any) => (
                  <div className="field" key={field.id}>
                    <label htmlFor={`channel-${field.id}`}>
                      {field.label}
                      {field.optional ? (
                        <span className="muted"> {tr('desktop.channels.optional')}</span>
                      ) : null}
                    </label>
                    <input
                      id={`channel-${field.id}`}
                      type={field.secret ? 'password' : 'text'}
                      value={credentials[field.id] ?? field.value ?? ''}
                      placeholder={field.hasValue && field.secret ? tr('common.savedLeaveBlank') : ''}
                      autoComplete={field.secret ? 'new-password' : 'off'}
                      spellCheck={false}
                      maxLength={4096}
                      required={!field.optional && !(field.secret && field.hasValue)}
                      disabled={busy}
                      onChange={(event) => setDraft({ ...draft, [field.id]: event.target.value })}
                    />
                  </div>
                ))}
              </div>
              <p className="muted">{tr('desktop.channels.keysEncryptedComputer')}</p>
              {saveError ? (
                <div
                  id="channel-config-error"
                  ref={configErrorRef}
                  className="channel-error notice error"
                  role="alert"
                  tabIndex={-1}
                >
                  <p>{problemMessage(error, 'channel')}</p>
                  <details className="fault-details">
                    <summary>{tr('common.troubleshootingDetails')}</summary>
                    <pre>{error}</pre>
                  </details>
                </div>
              ) : null}
              <div className="actions">
                <Button
                  label={tr('desktop.channels.saveAndConnect')}
                  icon="check"
                  variant="primary"
                  type="submit"
                  data-testid="channel:save"
                  disabled={busy || (item.bound && !edited)}
                />
              </div>
            </form>
          ) : null}
          {item.callbackUrl ? (
            <div className="channel-callback">
              <label htmlFor="channel-callback">{tr('desktop.channels.callbackUrl')}</label>
              <input id="channel-callback" value={item.callbackUrl} readOnly />
              <p className="inline-help">{tr('desktop.channels.enterUrlWecom')}</p>
            </div>
          ) : null}
        </details>
      ) : null}
      {item.available !== false && item.bound ? (
        <div className="channel-account-actions">
          <div className="actions wrap">
            {item.qrLogin ? (
              <Button
                label={tr('desktop.channels.scanAgain')}
                icon="chat"
                className="small"
                data-testid="channel:login"
                disabled={busy}
                onClick={() => void login()}
              />
            ) : null}
            {connected ? (
              <Button
                label={tr('common.disconnect')}
                className="small"
                data-testid="channel:disconnect"
                disabled={busy}
                onClick={() => void run(() => invoke('disconnect'))}
              />
            ) : null}
            <Button
              label={tr('desktop.channels.viewConversationsApp')}
              icon="history"
              variant="quiet small"
              onClick={() => void host.openHistory(item.id)}
            />
          </div>
          <Button
            label={tr('desktop.channels.removeAccount')}
            variant="danger quiet small"
            data-testid="channel:remove"
            disabled={busy}
            onClick={() => void remove()}
          />
        </div>
      ) : null}
    </div>
  );
}
