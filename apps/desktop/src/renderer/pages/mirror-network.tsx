import { useEffect, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { Button } from '../components/button.js';
import { Icon } from '../components/icon.js';
import { useHost } from '../host/context.js';
import { errorDetail } from '../lib/feedback.js';
import { formatTime } from '../lib/helpers.js';
import { useHostStore } from '../state/host.js';

type MirrorCommand = 'check' | 'set' | 'firewall' | 'save';
type Route = {
  connection: 'waiting' | 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed';
  selectedPath: 'ipv6' | 'ipv4-natmap' | null;
  ipv4: 'checking' | 'mapped' | 'unstable' | 'unavailable' | 'unchecked';
};
type NetworkStatus = {
  configured?: boolean;
  broker?: string;
  stun?: string;
  stunCustom?: boolean;
  components: boolean;
  invalid?: boolean;
  checkedAt?: number;
  service?: 'available' | 'unsupported' | 'incompatible' | 'unreachable' | 'unchecked';
  firewall?: 'allowed' | 'required' | 'blocked' | 'policy' | 'off' | 'unsupported' | 'unknown';
  ipv6?: boolean;
  session?: Route | null;
  permissionCanceled?: boolean;
  permissionFailed?: boolean;
};

function availabilityLabel({
  enabled,
  failed,
  checking,
  state,
  session,
}: {
  enabled: boolean;
  failed: boolean;
  checking: boolean;
  state?: NetworkStatus;
  session?: Route | null;
}) {
  if (!enabled) return 'disabled';
  if (failed) return 'checkFailed';
  if (checking || !state?.checkedAt) return 'checking';
  if (!state.components) return 'missingComponents';
  if (state.invalid) return 'invalidConfiguration';
  if (!state.configured) return 'notConfigured';
  if (session?.connection === 'connected') return 'connected';
  if (state.service === 'unsupported') return 'serviceUnsupported';
  if (state.service === 'incompatible') return 'serviceIncompatible';
  if (state.service !== 'available') return 'serviceUnavailable';
  if (state.firewall === 'blocked' || state.firewall === 'policy') return 'firewallBlocked';
  if (state.firewall === 'required') return 'permissionRequired';
  if (state.firewall === 'unknown') return 'firewallUnknown';
  return 'ready';
}

export function MirrorNetwork() {
  const host = useHost();
  const savedEnabled = useHostStore((store) => store.snapshot?.settings.mirrorLinksEnabled !== false);
  const state = useHostStore((store): NetworkStatus | undefined => store.snapshot?.remoteAccessSettings);
  const active = useHostStore((store) => !!store.snapshot?.remoteAccess);
  const [working, setWorking] = useState<MirrorCommand | null>('check');
  const [failed, setFailed] = useState(false);
  const [live, setLive] = useState<Route | null>();
  const [pendingEnabled, setPendingEnabled] = useState<boolean>();
  const [broker, setBroker] = useState(state?.broker || '');
  const [stun, setStun] = useState(state?.stunCustom ? state.stun || '' : '');
  const [brokerError, setBrokerError] = useState('');
  const enabled = pendingEnabled ?? savedEnabled;

  useEffect(() => {
    setBroker(state?.broker || '');
  }, [state?.broker]);

  useEffect(() => {
    setStun(state?.stunCustom ? state.stun || '' : '');
  }, [state?.stun, state?.stunCustom]);

  useEffect(() => {
    let mounted = true;
    void host.invoke('settings.network.mirror.check').then(
      () => mounted && setWorking(null),
      () => {
        if (!mounted) return;
        setWorking(null);
        setFailed(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [host]);

  useEffect(() => {
    setLive(undefined);
    if (!active || working) return;
    let mounted = true;
    let pending = false;
    const update = async () => {
      if (pending) return;
      pending = true;
      const result = await host.invoke<Route | null>('settings.network.mirror.session').catch(() => null);
      pending = false;
      if (mounted) setLive(result);
    };
    void update();
    const timer = setInterval(update, 2500);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [host, active, working]);

  async function run(command: MirrorCommand, input?: { enabled: boolean }) {
    setWorking(command);
    setFailed(false);
    if (input) setPendingEnabled(input.enabled);
    try {
      await host.invoke('settings.network.mirror.' + command, input);
    } catch {
      setFailed(true);
    } finally {
      if (input) setPendingEnabled(undefined);
      setWorking(null);
    }
  }

  async function saveBroker() {
    setWorking('save');
    setBrokerError('');
    try {
      await host.invoke('settings.network.mirror.save', { broker, stun });
    } catch (error) {
      setBrokerError(errorDetail(error) || tr('desktop.mirrorNetwork.saveFailed'));
    } finally {
      setWorking(null);
    }
  }

  const firewall = state?.firewall;
  const route = active ? (live === undefined ? state?.session : live) : null;
  const permissionNeeded = firewall === 'required';
  const service = state?.service;
  const availability = availabilityLabel({
    enabled,
    failed,
    checking: working === 'check',
    state,
    session: route,
  });
  const session = route?.connection;
  const connectionLabel = () => {
    if (session === 'connected') return route?.selectedPath || 'connected';
    if (session === 'failed' || session === 'disconnected') return 'interrupted';
    if (session === 'connecting') return 'connecting';
    return active ? 'waiting' : 'idle';
  };

  return (
    <>
      <h2 id="mirror-network-heading" className="settings-group-title">
        {tr('desktop.mirrorNetwork.heading')}
      </h2>
      <section className="settings-group mirror-network" aria-labelledby="mirror-network-heading">
        <div className="setting-row">
          <div>
            <label htmlFor="setting-mirror-links">{tr('desktop.mirrorNetwork.links')}</label>
            <p id="mirror-network-help">{tr('desktop.mirrorNetwork.help')}</p>
          </div>
          <input
            id="setting-mirror-links"
            type="checkbox"
            role="switch"
            checked={enabled}
            disabled={!!working}
            aria-describedby="mirror-network-help"
            onChange={(event) => void run('set', { enabled: event.target.checked })}
          />
        </div>
        <div className="setting-row mirror-network-broker">
          <div>
            <label htmlFor="setting-mirror-broker">{tr('desktop.mirrorNetwork.broker')}</label>
            <p id="mirror-network-broker-help">{tr('desktop.mirrorNetwork.brokerHelp')}</p>
          </div>
          <div className="actions">
            <input
              id="setting-mirror-broker"
              type="url"
              inputMode="url"
              spellCheck={false}
              value={broker}
              placeholder="https://mirror.example.com/p2p"
              disabled={!!working}
              aria-describedby="mirror-network-broker-help"
              onChange={(event) => setBroker(event.target.value)}
            />
          </div>
        </div>
        <div className="setting-row mirror-network-broker">
          <div>
            <label htmlFor="setting-mirror-stun">{tr('desktop.mirrorNetwork.stun')}</label>
            <p id="mirror-network-stun-help">{tr('desktop.mirrorNetwork.stunHelp')}</p>
          </div>
          <div className="actions">
            <input
              id="setting-mirror-stun"
              type="text"
              inputMode="url"
              spellCheck={false}
              value={stun}
              placeholder={state?.stun || 'mirror.example.com:3478'}
              disabled={!!working}
              aria-describedby="mirror-network-stun-help"
              onChange={(event) => setStun(event.target.value)}
            />
            <Button
              label={tr('desktop.mirrorNetwork.saveBroker')}
              data-testid="mirror-broker-save"
              disabled={!!working || !broker.trim()}
              onClick={() => void saveBroker()}
            />
          </div>
        </div>
        {brokerError ? (
          <p className="mirror-network-error" role="alert">
            {brokerError}
          </p>
        ) : null}
        <div className="setting-row mirror-network-status">
          <div>
            <span className="mirror-status-label" role="status">
              <i
                className={'status-dot ' + (['ready', 'connected'].includes(availability) ? 'ready' : '')}
                aria-hidden="true"
              />
              {tr(`desktop.mirrorNetwork.state.${availability}`)}
            </span>
            {state?.permissionCanceled && permissionNeeded ? (
              <p>{tr('desktop.mirrorNetwork.permissionCanceled')}</p>
            ) : null}
            {state?.permissionFailed ? <p>{tr('desktop.mirrorNetwork.permissionFailed')}</p> : null}
            {working === 'firewall' ? <p>{tr('desktop.mirrorNetwork.authorizing')}</p> : null}
          </div>
          <div className="actions mirror-network-actions">
            {host.platform === 'win32' && permissionNeeded && enabled ? (
              <Button
                label={tr('desktop.mirrorNetwork.allowFirewall')}
                data-testid="mirror-firewall"
                disabled={!!working}
                onClick={() => void run('firewall')}
              />
            ) : null}
            <Button
              label={tr('desktop.mirrorNetwork.check')}
              icon="refresh"
              data-testid="mirror-network-check"
              disabled={!!working}
              onClick={() => void run('check')}
            />
          </div>
        </div>
        <details className="mirror-network-details">
          <summary>
            {tr('desktop.mirrorNetwork.details')}
            <Icon name="chevron" />
          </summary>
          <dl>
            <dt>{tr('desktop.mirrorNetwork.signal')}</dt>
            <dd>{tr(`desktop.mirrorNetwork.signal.${service || 'unchecked'}`)}</dd>
            {host.platform === 'win32' ? (
              <>
                <dt>{tr('desktop.mirrorNetwork.firewall')}</dt>
                <dd>{tr(`desktop.mirrorNetwork.firewall.${firewall || 'unknown'}`)}</dd>
              </>
            ) : null}
            <dt>{tr('desktop.mirrorNetwork.ipv6')}</dt>
            <dd>
              {tr(
                `desktop.mirrorNetwork.ipv6.${!state?.checkedAt ? 'unchecked' : state.ipv6 ? 'candidate' : 'unavailable'}`,
              )}
            </dd>
            <dt>{tr('desktop.mirrorNetwork.ipv4')}</dt>
            <dd>{tr(`desktop.mirrorNetwork.ipv4.${route?.ipv4 || 'unchecked'}`)}</dd>
            <dt>{tr('desktop.mirrorNetwork.session')}</dt>
            <dd>{tr(`desktop.mirrorNetwork.session.${connectionLabel()}`)}</dd>
          </dl>
          {state?.checkedAt ? (
            <p className="muted">
              {tr('desktop.mirrorNetwork.checked', {
                p0: formatTime(new Date(state.checkedAt).toISOString()),
              })}
            </p>
          ) : null}
        </details>
      </section>
    </>
  );
}
