import { useEffect, useRef, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { terminalStatuses } from '../../../../../packages/shared/src/task-status.mjs';
import { problemMessage } from '../lib/feedback.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { formatTime, StatusBadge } from '../lib/helpers.js';
import { Button } from '../components/button.js';
import { Dialog } from '../components/dialog.js';
import { Icon } from '../components/icon.js';

export function WechatPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const [connectOpen, setConnectOpen] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const loginRequest = useRef<symbol | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [screenshot, setScreenshot] = useState(false);
  const [keepAwake, setKeepAwake] = useState(false);
  const [shareMemory, setShareMemory] = useState(false);
  if (!snapshot) return null;
  const wx = snapshot.wechat || {};
  const connected = wx.status === 'connected';
  const connecting = ['connecting', 'reconnecting'].includes(wx.status);
  const tasks = (snapshot.tasks || []).filter((task: any) => task.source === 'wechat');
  useEffect(() => {
    setScreenshot(!!wx.screenshot);
    setKeepAwake(!!snapshot.settings.wechatKeepAwake);
    setShareMemory(!!wx.localFiles);
  }, [wx.screenshot, wx.localFiles, snapshot.settings.wechatKeepAwake]);

  async function run(action: () => Promise<any>, message?: string) {
    setBusy(true);
    setError('');
    try {
      await action();
      await host.refresh();
      if (message) host.toast(message);
    } catch (cause: any) {
      setError(problemMessage(cause, 'wechat'));
    } finally {
      setBusy(false);
    }
  }

  async function runLogin(action: () => Promise<unknown>, onSuccess?: () => void) {
    if (loginRequest.current) return;
    const request = Symbol();
    loginRequest.current = request;
    setLoginBusy(true);
    setLoginError('');
    try {
      await action();
      if (loginRequest.current !== request) return;
      onSuccess?.();
      await host.refresh();
    } catch (cause) {
      if (loginRequest.current === request) setLoginError(problemMessage(cause, 'wechat'));
    } finally {
      if (loginRequest.current === request) {
        loginRequest.current = null;
        setLoginBusy(false);
      }
    }
  }

  async function bind() {
    setConnectOpen(true);
    setVerifyCode('');
    await runLogin(() => host.invoke('wechat.login'));
  }

  function closeConnect() {
    const loginId = useHostStore.getState().snapshot?.wechat?.loginId;
    const cancel = loginRequest.current || loginId;
    loginRequest.current = null;
    setLoginBusy(false);
    setConnectOpen(false);
    if (cancel)
      void host.invoke('wechat.cancelLogin').catch((cause) => setError(problemMessage(cause, 'wechat')));
  }

  async function connect() {
    await run(() => host.invoke('wechat.connect'));
  }

  async function disconnect() {
    if (
      tasks.some((task: any) => !terminalStatuses.has(task.status)) &&
      !(await host.confirm(
        tr('desktop.disconnectWechat'),
        tr('desktop.stopsPhoneOperations'),
        tr('desktop.disconnect'),
      ))
    )
      return;
    await run(() => host.invoke('wechat.disconnect'));
  }

  async function reauthorize() {
    if (
      !(await host.confirm(
        tr('desktop.authorizeWechatAgain'),
        tr('desktop.replaceLocalLink', { p0: wx.account || '' }),
        tr('desktop.generateNewQr'),
      ))
    )
      return;
    await bind();
  }

  async function remove() {
    if (
      !(await host.confirm(
        tr('desktop.removeLocalWechat'),
        tr('desktop.stopsPhoneOperationsWechat'),
        tr('desktop.removeLocalLink'),
        true,
      ))
    )
      return;
    await run(() => host.invoke('wechat.remove'));
  }

  async function toggleScreenshot(next: boolean) {
    setScreenshot(next);
    try {
      await host.invoke('wechat.screenshot', { enabled: next });
      await host.refresh();
    } catch (cause: any) {
      setScreenshot(!next);
      setError(problemMessage(cause, 'wechat'));
    }
  }

  async function toggleKeepAwake(next: boolean) {
    setKeepAwake(next);
    try {
      await host.invoke('settings.save', { wechatKeepAwake: next });
      await host.refresh();
    } catch (cause: any) {
      setKeepAwake(!next);
      setError(problemMessage(cause, 'wechat'));
    }
  }

  async function toggleShareMemory(next: boolean) {
    setShareMemory(next);
    setBusy(true);
    setError('');
    try {
      await host.invoke('wechat.localFiles', { enabled: next });
      await host.refresh();
    } catch (cause: any) {
      setShareMemory(!next);
      setError(problemMessage(cause, 'wechat'));
    } finally {
      setBusy(false);
    }
  }

  const statusText = !wx.bound
    ? tr('desktop.scanWechatConfirmPhone')
    : connected
      ? tr('desktop.nowSendMessages')
      : connecting
        ? tr('common.connecting')
        : tr('desktop.wechatDisconnectedChoose');

  return (
    <div className="page library-page channel-page" data-scroll="wechat">
      <h1 className="visually-hidden">{tr('common.wechat')}</h1>
      <section className="channel-account">
        <div className="connection-heading">
          <div className="wx-symbol">
            <Icon name="chat" />
          </div>
          <div className="row-main">
            <h2>{wx.bound ? wx.account || tr('common.wechat') : tr('desktop.connectWechat')}</h2>
            <p>{statusText}</p>
            <div className="actions">
              {!wx.bound ? (
                <Button
                  label={tr('desktop.scanWechat')}
                  icon="plus"
                  variant="primary"
                  data-testid="bind"
                  disabled={busy}
                  onClick={() => void bind()}
                />
              ) : !connected ? (
                <Button
                  label={connecting ? tr('common.connecting') : tr('common.reconnect')}
                  icon="refresh"
                  variant="primary"
                  data-testid="connectWechat"
                  aria-busy={connecting ? 'true' : undefined}
                  disabled={connecting || busy}
                  onClick={() => void connect()}
                />
              ) : null}
              <Button
                label={tr('desktop.wechatHelp')}
                icon="help"
                variant="quiet"
                data-testid="wechatHelp"
                onClick={() =>
                  void (async () => {
                    await host.navigate('settings', 'help');
                    setTimeout(() => document.getElementById('help-topic-wechat')?.focus(), 50);
                  })()
                }
              />
            </div>
          </div>
        </div>
        {wx.error ? (
          <div className="notice error">
            <p>{problemMessage(wx.error, 'wechat')}</p>
          </div>
        ) : null}
        {error ? (
          <div className="notice error" role="alert">
            <p>{error}</p>
          </div>
        ) : null}
      </section>
      {wx.bound ? (
        <section className="channel-preferences" aria-label={tr('common.messages')}>
          <div className="setting-row">
            <div>
              <label htmlFor="wx-screenshot">{tr('common.includeScreenshotResults')}</label>
            </div>
            <input
              type="checkbox"
              id="wx-screenshot"
              aria-label={tr('common.includeScreenshotResults')}
              checked={screenshot}
              onChange={(event) => void toggleScreenshot(event.target.checked)}
            />
          </div>
          <div className="setting-row">
            <div>
              <label htmlFor="wx-keepawake">{tr('common.keepComputerAwake')}</label>
            </div>
            <input
              type="checkbox"
              id="wx-keepawake"
              aria-label={tr('common.keepComputerAwake')}
              checked={keepAwake}
              onChange={(event) => void toggleKeepAwake(event.target.checked)}
            />
          </div>
          <div className="setting-row">
            <div>
              <label htmlFor="wx-share-memory">{tr('desktop.wechatShareMemory')}</label>
              <p id="wx-share-memory-description" className="muted">
                {tr('desktop.wechatShareMemoryDescription')}
              </p>
            </div>
            <input
              type="checkbox"
              id="wx-share-memory"
              aria-describedby="wx-share-memory-description"
              checked={shareMemory}
              disabled={busy}
              onChange={(event) => void toggleShareMemory(event.target.checked)}
            />
          </div>
        </section>
      ) : null}
      {wx.bound ? (
        <div className="channel-account-actions">
          <div className="actions wrap">
            {connected ? (
              <Button
                label={tr('common.disconnect')}
                className="small"
                data-testid="disconnectWechat"
                disabled={busy}
                onClick={() => void disconnect()}
              />
            ) : null}
            <Button
              label={tr('desktop.useWechatAccount')}
              variant="quiet small"
              data-testid="reauthorize"
              disabled={busy}
              onClick={() => void reauthorize()}
            />
          </div>
          <Button
            label={tr('desktop.removeWechatAccount')}
            variant="danger quiet small"
            data-testid="removeWechat"
            disabled={busy}
            onClick={() => void remove()}
          />
        </div>
      ) : null}
      <div className="channel-config-actions">
        <Button
          label={tr('desktop.mirrorNetwork.fromChannel')}
          icon="network"
          data-testid="open-mirror-settings"
          onClick={() => void host.navigate('settings', 'network').catch((cause) => host.reportError(cause))}
        />
      </div>
      {tasks.length ? (
        <section className="channel-section">
          <div className="section-head">
            <h2>{tr('desktop.recentWechatConversations')}</h2>
            <Button
              label={tr('desktop.viewAll')}
              icon="arrow"
              variant="link"
              onClick={() => void host.openHistory('wechat')}
            />
          </div>
          <div className="history-list">
            {tasks.slice(0, 4).map((task: any) => (
              <div className="history-row" key={task.id}>
                <button
                  className="history-main"
                  data-id={task.id}
                  onClick={() => void host.navigate('workbench', undefined, task.id)}
                >
                  <strong>{task.title}</strong>
                  <span>{formatTime(task.createdAt, true)}</span>
                </button>
                <StatusBadge status={task.status} />
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <WechatConnectDialog
        open={connectOpen}
        onClose={closeConnect}
        verifyCode={verifyCode}
        onVerifyCode={setVerifyCode}
        busy={loginBusy}
        onVerify={() =>
          void runLogin(
            () => host.invoke('wechat.verify', { code: verifyCode, loginId: wx.loginId }),
            () => setVerifyCode(''),
          )
        }
        onRefresh={() => void runLogin(() => host.invoke('wechat.login'))}
        error={loginError}
      />
    </div>
  );
}

function WechatConnectDialog({
  open,
  onClose,
  verifyCode,
  onVerifyCode,
  busy,
  onVerify,
  onRefresh,
  error,
}: {
  open: boolean;
  onClose: () => void;
  verifyCode: string;
  onVerifyCode: (value: string) => void;
  busy: boolean;
  onVerify: () => void;
  onRefresh: () => void;
  error: string;
}) {
  const snapshot = useHostStore((state) => state.snapshot);
  const wx = snapshot?.wechat || {};
  const done = wx.bound && wx.status === 'connected' && !wx.error;
  const content =
    wx.status === 'need_verifycode' ? (
      <div className="field">
        <label htmlFor="wx-verify">{tr('desktop.enterCodeShown')}</label>
        <input
          id="wx-verify"
          type="password"
          autoComplete="off"
          value={verifyCode}
          onChange={(event) => onVerifyCode(event.target.value)}
        />
        <Button
          label={tr('desktop.confirm')}
          icon="check"
          variant="primary"
          data-testid="verifyWechat"
          disabled={busy}
          onClick={onVerify}
        />
      </div>
    ) : wx.error ? (
      <p>{tr('desktop.wechatDidntConnect')}</p>
    ) : done ? (
      <p>{tr('desktop.nowSendMessages')}</p>
    ) : wx.status === 'waiting_confirm' ? (
      <p>{tr('desktop.tapConfirmWechat')}</p>
    ) : wx.status === 'expired' ? (
      <p>{tr('desktop.codeExpiredChoose')}</p>
    ) : wx.qr && String(wx.qr).startsWith('data:image/') ? (
      <>
        <p>{tr('desktop.scanWechatConfirm')}</p>
        <img className="qr" src={wx.qr} alt={tr('desktop.qrCodeConnect')} />
      </>
    ) : (
      <p>{tr('desktop.gettingReadyConnect')}</p>
    );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next ? onClose() : undefined)}
      title={tr('desktop.connectWechat')}
      type="qr"
      closeLabel={tr('desktop.closeDialog')}
      className="qr"
      footer={
        done ? (
          <Button label={tr('desktop.done')} icon="check" variant="primary" onClick={onClose} />
        ) : (
          <>
            <Button label={tr('common.cancel')} variant="quiet" onClick={onClose} />
            <Button
              label={tr('common.refreshQrCode')}
              icon="refresh"
              data-testid="refreshQR"
              disabled={busy}
              onClick={onRefresh}
            />
          </>
        )
      }
    >
      <div id="qr-content" className="qr-status">
        {content}
      </div>
      {error ? (
        <p className="notice error" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
