import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { problemMessage } from '../lib/feedback.js';
import { Button } from './button.js';
import { Dialog } from './dialog.js';
import { Icon } from './icon.js';

type Phone = { serial: string; state: string; model?: string; transport?: string };
type Wireless = {
  id: string;
  status: string;
  qr?: string;
  expiresAt?: number;
  paired?: boolean;
  host?: string;
  serial?: string;
  error?: string;
};
type Method = 'usb' | 'wireless' | 'manual';
type Step = 'pair' | 'address';
type Busy = '' | 'scan' | 'pair' | 'connect' | 'allow' | 'retry';

type Flow = {
  method: Method;
  existing: Set<string>;
  target: string;
  qrId: string;
  qr?: Wireless;
  step: Step;
  busy: Busy;
  error: string;
  onboarding: boolean;
};

type ManualFields = {
  host: string;
  pairPort: string;
  code: string;
  pairedHost: string;
  port: string;
};

type Feedback = { text: string; error: boolean };

type FooterButton = {
  label: string;
  action: string;
  disabled?: boolean;
  quiet?: boolean;
};

const emptyManual = (): ManualFields => ({
  host: '',
  pairPort: '',
  code: '',
  pairedHost: '',
  port: '',
});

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

function phoneName(snapshot: any, phone: Phone) {
  return (
    snapshot?.settings?.aliases?.[phone.serial] ||
    (phone.model && phone.model !== phone.serial
      ? phone.model
      : tr('desktop.connection.androidPhone', { p0: phone.serial.slice(-4) }))
  );
}

function permitted(snapshot: any, phone?: Phone) {
  return phone?.state === 'device' && !snapshot?.settings?.excludedDevices?.includes(phone.serial);
}

function wirelessFor(flow: Flow, snapshot: any): Wireless | undefined {
  const current = snapshot?.wireless;
  if (flow.qrId && current?.id === flow.qrId) return current;
  return flow.qr;
}

function existingSerials(flow: Flow, snapshot: any) {
  const all: Phone[] = snapshot?.devices || [];
  return new Set(
    [...flow.existing].filter((serial) =>
      all.some((phone) => phone.serial === serial && phone.state === 'device'),
    ),
  );
}

function usbCandidates(flow: Flow, snapshot: any) {
  const existing = existingSerials(flow, snapshot);
  return ((snapshot?.devices || []) as Phone[]).filter(
    (phone) =>
      phone.transport === 'USB' &&
      !existing.has(phone.serial) &&
      ['device', 'offline', 'unauthorized'].includes(phone.state),
  );
}

function resolveTarget(flow: Flow, snapshot: any) {
  if (flow.target) return flow.target;
  if (flow.method === 'usb') {
    const candidates = usbCandidates(flow, snapshot);
    return candidates.length === 1 ? candidates[0].serial : '';
  }
  if (flow.method === 'wireless' && flow.busy !== 'retry') {
    const wireless = wirelessFor(flow, snapshot);
    if (wireless?.status === 'connected' && wireless.serial) return wireless.serial;
  }
  return '';
}

export function ConnectionGuide() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const request = useUiStore((state) => state.connectionGuide);
  const setUi = useUiStore((state) => state.setUi);
  const [flow, setFlow] = useState<Flow | null>(null);
  const flowRef = useRef<Flow | null>(null);
  const snapshotRef = useRef<any>(null);
  const sessionRef = useRef(0);
  snapshotRef.current = snapshot;

  const [brand, setBrand] = useState<'android' | 'samsung'>('android');
  const [manual, setManual] = useState<ManualFields>(emptyManual);
  const manualRef = useRef(manual);
  manualRef.current = manual;
  const [invalidField, setInvalidField] = useState('');
  const [password, setPassword] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [kind, setKind] = useState<'pin' | 'password'>('pin');
  const [saveLabel, setSaveLabel] = useState(() => tr('common.savePassword'));
  const [placeholderOverride, setPlaceholderOverride] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>({ text: '', error: false });
  const [lockSerial, setLockSerial] = useState('');
  const lockSerialRef = useRef('');
  const [now, setNow] = useState(Date.now());

  const hostRef = useRef<HTMLInputElement>(null);
  const pairPortRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const pairedHostRef = useRef<HTMLInputElement>(null);
  const portRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const feedbackRef = useRef<HTMLParagraphElement>(null);

  const fieldRefs: Record<string, { current: HTMLInputElement | null }> = {
    'wireless-host': hostRef,
    'wireless-pair-port': pairPortRef,
    'wireless-code': codeRef,
    'connection-paired-host': pairedHostRef,
    'wireless-port': portRef,
  };

  function commitFlow(next: Flow | null) {
    flowRef.current = next;
    setFlow(next);
  }

  function patchFlow(patch: Partial<Flow>): Flow | null {
    const current = flowRef.current;
    if (!current) return null;
    const next: Flow = { ...current, ...patch };
    if (patch.existing) next.existing = new Set(patch.existing);
    commitFlow(next);
    return next;
  }

  const owns = (session: number) => sessionRef.current === session && flowRef.current !== null;

  function cancelQr() {
    const current = flowRef.current;
    if (!current) return;
    const id = current.qrId;
    patchFlow({
      qrId: '',
      qr: undefined,
      busy: current.busy === 'retry' ? '' : current.busy,
    });
    if (id) void host.invoke('device.qr.cancel', { id }).catch(() => {});
  }

  async function startQr(session: number) {
    if (!flowRef.current) return;
    cancelQr();
    patchFlow({ method: 'wireless', target: '', error: '' });
    const id = crypto.randomUUID();
    patchFlow({ qrId: id });
    try {
      const result = await host.invoke('device.qr.start', { id });
      const current = flowRef.current;
      if (owns(session) && current?.qrId === id && !current.qr && result?.id === id)
        patchFlow({ qr: result });
    } catch (error) {
      const current = flowRef.current;
      if (owns(session) && current?.qrId === id) patchFlow({ error: problemMessage(error, 'wireless') });
    }
  }

  async function detect(session: number) {
    const current = flowRef.current;
    if (!current || current.busy) return;
    patchFlow({ busy: 'scan', error: '' });
    try {
      await host.invoke('device.refresh');
    } catch {
      if (owns(session) && flowRef.current?.method === 'usb')
        patchFlow({ error: tr('desktop.connection.checkPhonesTry') });
    } finally {
      if (owns(session)) patchFlow({ busy: '' });
    }
  }

  async function usbFlow(session: number) {
    if (!flowRef.current) return;
    cancelQr();
    patchFlow({ method: 'usb', target: '', error: '' });
    return detect(session);
  }

  function manualFlow(hostValue = '') {
    if (!flowRef.current) return;
    cancelQr();
    patchFlow({
      method: 'manual',
      target: '',
      step: hostValue ? 'address' : 'pair',
      error: '',
    });
    setManual({
      host: hostValue,
      pairPort: '',
      code: '',
      pairedHost: hostValue,
      port: '',
    });
    setInvalidField('');
    requestAnimationFrame(() => {
      (hostValue ? portRef : hostRef).current?.focus();
    });
  }

  function selectPhone(serial: string) {
    const current = flowRef.current;
    if (!current || current.method !== 'usb') return;
    if (!((snapshotRef.current?.devices || []) as Phone[]).some((phone) => phone.serial === serial)) return;
    patchFlow({ target: serial, error: '' });
  }

  function resetFlow(session: number) {
    const current = flowRef.current;
    if (!current) return;
    const existing = new Set(current.existing);
    const target = resolveTarget(current, snapshotRef.current);
    if (target) existing.add(target);
    patchFlow({ existing });
    void usbFlow(session);
  }

  async function retryQr(session: number) {
    const current = flowRef.current;
    if (!current || !current.qrId || current.busy) return;
    const id = current.qrId;
    patchFlow({ busy: 'retry', target: '', error: '' });
    try {
      const result = await host.invoke('device.qr.retry', { id });
      const next = flowRef.current;
      if (owns(session) && next?.qrId === id && result?.id === id) patchFlow({ qr: result });
    } catch (error) {
      const next = flowRef.current;
      if (owns(session) && next?.qrId === id) patchFlow({ error: problemMessage(error, 'wireless') });
    } finally {
      const next = flowRef.current;
      if (owns(session) && next?.qrId === id) patchFlow({ busy: '' });
    }
  }

  async function allowAccess(session: number) {
    const current = flowRef.current;
    if (!current || current.busy) return;
    const target = resolveTarget(current, snapshotRef.current);
    patchFlow({ busy: 'allow', error: '' });
    try {
      await host.invoke('device.availability', { serial: target, excluded: false });
    } catch {
      if (owns(session)) patchFlow({ error: tr('desktop.connection.updatePhoneAccess') });
    } finally {
      if (owns(session)) patchFlow({ busy: '' });
    }
  }

  async function submitManual(session: number) {
    const current = flowRef.current;
    if (!current || current.busy || current.method !== 'manual') return;
    const fields = manualRef.current;
    const pairing = current.step === 'pair';
    const hostId = pairing ? 'wireless-host' : 'connection-paired-host';
    const portId = pairing ? 'wireless-pair-port' : 'wireless-port';
    const address = (pairing ? fields.host : fields.pairedHost).trim();
    const port = Number(pairing ? fields.pairPort : fields.port);
    const code = fields.code.trim();
    const invalid = !address
      ? hostId
      : !Number.isInteger(port) || port < 1 || port > 65535
        ? portId
        : pairing && !/^[0-9]{6}$/.test(code)
          ? 'wireless-code'
          : '';
    if (invalid) {
      patchFlow({
        error: !address
          ? tr('desktop.connection.enterIpAddress')
          : invalid === 'wireless-code'
            ? tr('desktop.connection.enterSixDigit')
            : tr('desktop.connection.enterPortBetween'),
      });
      setInvalidField(invalid);
      requestAnimationFrame(() => fieldRefs[invalid]?.current?.focus());
      return;
    }
    patchFlow({ error: '', target: '', busy: pairing ? 'pair' : 'connect' });
    try {
      if (pairing) {
        await host.invoke('device.pair', { host: address, port, code });
        if (!owns(session)) return;
        patchFlow({ step: 'address' });
        setManual((previous) => ({ ...previous, code: '', pairedHost: address }));
      } else {
        const result = await host.invoke('device.connect', {
          host: address,
          port,
          confirmTarget: true,
        });
        if (owns(session) && result) patchFlow({ target: result.serial });
      }
    } catch {
      if (owns(session))
        patchFlow({
          error: pairing ? tr('common.pairingFailedCheck') : tr('common.wirelessConnectionFailed'),
        });
    } finally {
      if (owns(session)) {
        patchFlow({ busy: '' });
        if (pairing && flowRef.current?.step === 'address')
          requestAnimationFrame(() => portRef.current?.focus());
      }
    }
  }

  function showProblem(message: string) {
    setFeedback({ text: message, error: true });
    requestAnimationFrame(() => feedbackRef.current?.scrollIntoView({ block: 'nearest' }));
  }

  async function savePassword() {
    const current = flowRef.current;
    if (!current) return;
    const session = sessionRef.current;
    const targetSerial = lockSerialRef.current;
    const saved = snapshotRef.current?.deviceUnlocks?.[targetSerial];
    const canKeep = saved?.hasPassword && !saved.blocked && saved.kind === kind;
    if (!password && !canKeep) {
      showProblem(tr('common.enterPhonesScreenLock'));
      passwordRef.current?.focus();
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      await host.invoke('device.unlock.save', {
        serial: targetSerial,
        mode: 'automatic',
        kind,
        password,
      });
      if (!owns(session) || lockSerialRef.current !== targetSerial) return;
      setPassword('');
      setRevealed(false);
      setPlaceholderOverride(true);
      setSaveLabel(tr('common.savePassword'));
      setFeedback({ text: tr('desktop.connection.automaticUnlockSaved'), error: false });
    } catch (error) {
      if (!owns(session) || lockSerialRef.current !== targetSerial) return;
      showProblem(saveErrorText(error));
      setSaveLabel(tr('desktop.connection.retrySaving'));
    } finally {
      setSaving(false);
    }
  }

  function closeGuide() {
    const current = flowRef.current;
    if (current) {
      const id = current.qrId;
      if (id) void host.invoke('device.qr.cancel', { id }).catch(() => {});
    }
    sessionRef.current++;
    commitFlow(null);
    setUi({ connectionGuide: null });
  }

  async function finish() {
    const current = flowRef.current;
    if (!current) return;
    const target = resolveTarget(current, snapshotRef.current);
    const phones: Phone[] = snapshotRef.current?.devices || [];
    const phone = phones.find((entry) => entry.serial === target);
    if (!phone || !permitted(snapshotRef.current, phone)) return;
    const onboarding = current.onboarding;
    closeGuide();
    if (onboarding) {
      await host.refresh();
      return;
    }
    await host.navigate('workbench');
    requestAnimationFrame(() => document.getElementById('draft')?.focus());
  }

  function viewPhone() {
    const current = flowRef.current;
    if (!current) return;
    const target = resolveTarget(current, snapshotRef.current);
    const phones: Phone[] = snapshotRef.current?.devices || [];
    const phone = phones.find((entry) => entry.serial === target);
    if (!phone || !permitted(snapshotRef.current, phone)) return;
    const snap = snapshotRef.current;
    if (snap?.manual && snap.serial !== target) return;
    closeGuide();
    void host.inspectDevice(target);
  }

  function changeManual(field: keyof ManualFields, value: string) {
    setManual((previous) => ({ ...previous, [field]: value }));
    if (invalidField) setInvalidField('');
    if (flowRef.current?.error) patchFlow({ error: '' });
  }

  useEffect(() => {
    if (!request) {
      if (flowRef.current) {
        sessionRef.current++;
        commitFlow(null);
      }
      return;
    }
    if (flowRef.current?.qrId)
      void host.invoke('device.qr.cancel', { id: flowRef.current.qrId }).catch(() => {});
    const session = ++sessionRef.current;
    const snap = snapshotRef.current;
    const next: Flow = {
      method: request.initial,
      existing: new Set(
        ((snap?.devices || []) as Phone[])
          .filter((phone) => phone.state === 'device')
          .map((phone) => phone.serial),
      ),
      target: request.serial || '',
      qrId: '',
      step: 'pair',
      busy: '',
      error: '',
      onboarding: request.onboarding === true,
    };
    commitFlow(next);
    setBrand('android');
    setManual(emptyManual());
    setInvalidField('');
    setPassword('');
    setRevealed(false);
    setSaving(false);
    setSaveLabel(tr('common.savePassword'));
    setPlaceholderOverride(false);
    setKind('pin');
    setFeedback({ text: '', error: false });
    lockSerialRef.current = '';
    setLockSerial('');
    setNow(Date.now());
    if (request.initial === 'wireless') void startQr(session);
    else void detect(session);
  }, [request]);

  useEffect(() => {
    if (!flow || !snapshot) return;
    const all: Phone[] = snapshot.devices || [];
    const stale = [...flow.existing].filter(
      (serial) => !all.some((phone) => phone.serial === serial && phone.state === 'device'),
    );
    if (!stale.length) return;
    const existing = new Set(flow.existing);
    for (const serial of stale) existing.delete(serial);
    patchFlow({ existing });
  }, [flow, snapshot]);

  useEffect(() => {
    if (!flow || !flow.qrId || !snapshot) return;
    const current = snapshot.wireless;
    if (current?.id === flow.qrId && current !== flow.qr) patchFlow({ qr: current });
  }, [flow, snapshot]);

  useEffect(() => {
    if (!flow || !snapshot) return;
    if (flow.method === 'usb') {
      if (flow.target) return;
      const candidates = usbCandidates(flow, snapshot);
      if (candidates.length === 1) patchFlow({ target: candidates[0].serial });
      return;
    }
    if (flow.method === 'wireless' && !flow.target && flow.busy !== 'retry') {
      const wireless = wirelessFor(flow, snapshot);
      if (wireless?.status === 'connected' && wireless.serial) patchFlow({ target: wireless.serial });
    }
  }, [flow, snapshot]);

  useEffect(() => {
    if (!flow || !snapshot) return;
    const target = resolveTarget(flow, snapshot);
    const phone = ((snapshot.devices || []) as Phone[]).find((entry) => entry.serial === target);
    if (!phone || !permitted(snapshot, phone)) return;
    if (lockSerialRef.current === phone.serial) return;
    lockSerialRef.current = phone.serial;
    setLockSerial(phone.serial);
    const saved = snapshot.deviceUnlocks?.[phone.serial];
    setPassword('');
    setRevealed(false);
    setSaving(false);
    setSaveLabel(tr('common.savePassword'));
    setPlaceholderOverride(false);
    setKind(saved?.kind === 'password' ? 'password' : 'pin');
    setFeedback({
      text: saved?.blocked
        ? tr('desktop.connection.automaticUnlockFailed')
        : saved?.hasPassword
          ? tr('desktop.connection.automaticUnlockSaved')
          : '',
      error: !!saved?.blocked,
    });
  }, [flow, snapshot]);

  useEffect(() => {
    if (!request) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [request]);

  if (!request || !flow || !snapshot) return null;

  const all: Phone[] = snapshot.devices || [];
  const existing = existingSerials(flow, snapshot);
  const candidates = flow.method === 'usb' ? usbCandidates(flow, snapshot) : [];
  const wireless = wirelessFor(flow, snapshot);
  const target = resolveTarget(flow, snapshot);
  const phone = all.find((entry) => entry.serial === target);
  const ready = permitted(snapshot, phone);
  const connected = phone?.state === 'device';
  const scanning = flow.busy === 'scan';
  const multiple = !flow.target && candidates.length > 1;
  const others = all.filter(
    (entry) =>
      entry.state === 'device' && entry.serial !== target && (!multiple || !candidates.includes(entry)),
  );
  const stage = flow.busy === 'retry' ? 'paired' : wireless?.status;
  const waiting =
    stage === 'waiting_scan' && typeof wireless?.qr === 'string' && wireless.qr.startsWith('data:image/');
  const failed = stage === 'failed' || !!flow.error;
  const paired = !!wireless?.paired;
  const expired = stage === 'expired';
  const pairing = flow.step === 'pair';
  const complete = (
    pairing ? [manual.host, manual.pairPort, manual.code] : [manual.pairedHost, manual.port]
  ).every((value) => value.trim());
  const manualMessage =
    flow.busy === 'pair'
      ? tr('desktop.connection.pairingPhone')
      : flow.busy === 'connect' || flow.target
        ? tr('desktop.connection.connectingPhone')
        : pairing
          ? tr('desktop.connection.pairManually')
          : tr('desktop.connection.pairedEnterConnection');
  const saved = snapshot.deviceUnlocks?.[lockSerial];
  const canKeep = saved?.hasPassword && !saved.blocked && saved.kind === kind;
  const placeholder =
    canKeep || placeholderOverride ? tr('common.encryptedPasswordSaved') : tr('common.enterPhonesScreen');
  const expiresAt = wireless?.expiresAt;
  const seconds = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : 0;
  const countdownText = expiresAt
    ? tr('desktop.connection.codeExpires', {
        p0: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
      })
    : '';
  const wirelessLabel = wireless?.paired
    ? tr('desktop.connection.wirelessConnection')
    : tr('common.connectQrCode');

  let statusText = '';
  let statusReady = false;
  let primary: FooterButton = { label: '', action: '' };
  let secondary: FooterButton = { label: '', action: '', disabled: false };
  let usbSetupHidden = false;
  let usbHelpHidden = true;
  let usbCurrent: ReactNode = null;
  let qrHint = '';
  let qrAlternative = false;

  if (connected && phone) {
    statusReady = ready;
    statusText = ready
      ? tr('desktop.connection.phoneConnectedSend')
      : tr('desktop.connection.phoneConnectedAllow');
    if (ready) {
      const canView = !flow.onboarding && (!snapshot.manual || snapshot.serial === phone.serial);
      primary = {
        label: flow.onboarding
          ? tr('desktop.onboarding.finishPhone')
          : tr('desktop.connection.backConversation'),
        action: 'connectionDone',
      };
      secondary = {
        label: canView ? tr('desktop.connection.viewPhone') : '',
        action: 'connectionView',
      };
    } else {
      primary = {
        label: tr('common.allowAssistantAccess'),
        action: 'connect:allow',
        disabled: flow.busy === 'allow',
      };
      secondary = {
        label: tr('desktop.connection.choosePhone'),
        action: 'connect:reset',
      };
    }
  } else if (flow.method === 'usb') {
    usbSetupHidden = !!phone || multiple;
    usbHelpHidden = !(phone?.state === 'unauthorized' || phone?.state === 'offline');
    if (phone?.state === 'unauthorized') {
      usbCurrent = (
        <>
          <h3>{tr('desktop.connection.tapAllowPhone')}</h3>
          <p>{tr('desktop.connection.unlockPhoneTap')}</p>
        </>
      );
      statusText = tr('desktop.connection.waitingPermission', { p0: phoneName(snapshot, phone) });
    } else if (phone?.state === 'offline') {
      usbCurrent = <p>{tr('desktop.connection.unlockPhoneReconnect')}</p>;
      statusText = tr('desktop.connection.phoneUnavailable', { p0: phoneName(snapshot, phone) });
    } else {
      statusText = multiple
        ? tr('desktop.connection.multiplePhonesFound')
        : scanning
          ? tr('desktop.connection.lookingPhone')
          : tr('desktop.connection.waitingPhone');
    }
    primary = {
      label: multiple ? '' : scanning ? tr('desktop.connection.checking') : tr('common.checkAgain'),
      action: 'connect:detect',
      disabled: scanning,
      quiet: scanning || phone?.state === 'unauthorized',
    };
    secondary = {
      label: tr('desktop.connection.connectQrCode'),
      action: 'connect:wireless',
      disabled: false,
    };
  } else if (flow.method === 'wireless') {
    if (waiting) {
      statusText = tr('common.waitingScan');
    } else {
      let message = tr('desktop.connection.creatingQrCode');
      if (failed) {
        message = paired ? tr('common.pairedConnectionFailed') : tr('desktop.connection.pairingInterrupted');
        qrHint = paired
          ? tr('desktop.connection.reconnectPairingEnter')
          : flow.error || tr('desktop.connection.refreshQrCode');
      } else if (expired) {
        message = tr('common.qrCodeExpired');
        qrHint = tr('desktop.connection.refreshQrCodeScan');
      } else if (stage === 'pairing') {
        message = tr('desktop.connection.pairingPhone');
        qrHint = tr('desktop.connection.promptedPhoneTap');
      } else if (stage === 'paired') {
        message = tr('desktop.connection.pairedWaitingConnect');
        qrHint = tr('desktop.connection.keepWirelessDebugging');
      } else if (stage === 'connecting' || stage === 'connected') {
        message = tr('desktop.connection.connectingPhone');
        qrHint = tr('desktop.connection.phoneAppearConnects');
      }
      statusText = message;
    }
    const recovery = failed && paired;
    qrAlternative = !recovery && (waiting || failed || expired);
    primary = {
      label: recovery
        ? tr('common.reconnect')
        : waiting || failed || expired
          ? tr('common.refreshQrCode')
          : '',
      action: recovery ? 'connect:retry' : 'connect:qr',
      disabled: false,
      quiet: waiting,
    };
    secondary = {
      label: recovery
        ? tr('desktop.connection.enterConnectionAddress')
        : tr('desktop.connection.useDataCable'),
      action: recovery ? 'connect:address' : 'connect:usb',
      disabled: false,
    };
  } else {
    statusText = manualMessage;
    primary = {
      label: flow.busy ? manualMessage : pairing ? tr('desktop.connection.pair') : tr('common.connect'),
      action: 'connect:submit',
      disabled: !!flow.busy || !complete,
      quiet: !!flow.busy,
    };
    secondary = {
      label: tr('desktop.connection.backQrCode'),
      action: 'connect:wireless',
      disabled: !!flow.busy,
    };
  }

  const chooseButtons = (choices: Phone[]) =>
    choices.map((entry) => (
      <Button
        key={entry.serial}
        label={phoneName(snapshot, entry)}
        icon="phone"
        variant="quiet small"
        data-serial={entry.serial}
        data-testid="connect:select"
        onClick={() => selectPhone(entry.serial)}
      />
    ));

  const handlePrimary = () => {
    const session = sessionRef.current;
    switch (primary.action) {
      case 'connectionDone':
        void finish();
        return;
      case 'connect:allow':
        void allowAccess(session);
        return;
      case 'connect:detect':
        void detect(session);
        return;
      case 'connect:qr':
        void startQr(session);
        return;
      case 'connect:retry':
        void retryQr(session);
        return;
      case 'connect:submit':
        void submitManual(session);
        return;
      case 'connect:reset':
        resetFlow(session);
        return;
    }
  };

  const handleSecondary = () => {
    const session = sessionRef.current;
    switch (secondary.action) {
      case 'connectionView':
        viewPhone();
        return;
      case 'connect:wireless':
        void startQr(session);
        return;
      case 'connect:usb':
        void usbFlow(session);
        return;
      case 'connect:address': {
        const hostValue = wirelessFor(flow, snapshot)?.host;
        if (hostValue) manualFlow(hostValue);
        return;
      }
    }
  };

  return (
    <Dialog
      open={!!request}
      onOpenChange={(next) => {
        if (!next) closeGuide();
      }}
      title={tr('common.connectPhone')}
      type="connectionGuide"
      wide
      closeLabel={tr('desktop.closeDialog')}
      initialFocus={'[name="connection-method"]:checked'}
      footer={
        <>
          <Button
            id="connection-secondary"
            variant="quiet"
            label={secondary.label}
            hidden={!secondary.label}
            data-testid={secondary.action || undefined}
            disabled={secondary.disabled}
            onClick={handleSecondary}
          />
          <Button
            id="connection-primary"
            variant={primary.quiet ? 'quiet' : 'primary'}
            label={primary.label}
            hidden={!primary.label}
            data-testid={primary.action || undefined}
            disabled={primary.disabled}
            onClick={handlePrimary}
          />
        </>
      }
    >
      <div id="connection-guide">
        <div id="connection-methods" hidden={connected || flow.method === 'manual'}>
          <div className="connect-choices" role="radiogroup" aria-label={tr('desktop.connection.connection')}>
            <label>
              <input
                type="radio"
                name="connection-method"
                value="usb"
                checked={flow.method === 'usb'}
                disabled={['pair', 'connect', 'allow'].includes(flow.busy)}
                onChange={() => void usbFlow(sessionRef.current)}
              />
              <span>
                <strong>{tr('desktop.connection.connectCable')}</strong>
              </span>
            </label>
            <label>
              <input
                type="radio"
                name="connection-method"
                value="wireless"
                checked={flow.method !== 'usb'}
                disabled={['pair', 'connect', 'allow'].includes(flow.busy)}
                onChange={() => void startQr(sessionRef.current)}
              />
              <span>
                <strong>
                  <span id="connection-wireless-label">{wirelessLabel}</span>
                </strong>
              </span>
            </label>
          </div>
        </div>
        <div id="connection-status" className="connect-status" role="status">
          <span className={`status-dot ${statusReady ? 'connected' : 'waiting_device'}`} />
          <p>{statusText}</p>
        </div>
        <section id="connection-usb" hidden={connected || flow.method !== 'usb'}>
          <div id="connection-setup" hidden={usbSetupHidden}>
            <div className="connect-guide-heading">
              <h3>{tr('desktop.connection.setPhone')}</h3>
              <select
                id="connection-brand"
                aria-label={tr('desktop.connection.phoneBrand')}
                value={brand}
                onChange={(event) => setBrand(event.target.value as 'android' | 'samsung')}
              >
                <option value="android">{tr('desktop.connection.otherAndroid')}</option>
                <option value="samsung">Samsung Galaxy</option>
              </select>
            </div>
            <div id="connection-steps">
              <ol className="connect-steps">
                <li>
                  <strong>{tr('desktop.connection.enableDeveloperOptions')}</strong>
                  <p>
                    {brand === 'samsung'
                      ? tr('desktop.connection.settingsPhoneSoftware')
                      : tr('desktop.connection.settingsPhoneBuild')}{' '}
                    · {tr('desktop.connection.tapSevenTimes')}
                  </p>
                </li>
                <li>
                  <strong>{tr('desktop.connection.enableUsbDebugging')}</strong>
                  <p>{tr('desktop.connection.returnSettingsDeveloper')}</p>
                </li>
                <li>
                  <strong>{tr('desktop.connection.connectAuthorize')}</strong>
                  <p>{tr('desktop.connection.connectDataCable')}</p>
                </li>
              </ol>
            </div>
          </div>
          <div id="connection-usb-current" className="connect-copy">
            {usbCurrent}
          </div>
          <details id="connection-usb-help" className="connect-extra" hidden={usbHelpHidden}>
            <summary>
              {tr('desktop.connection.allowPromptPhone')}
              <Icon name="chevron" />
            </summary>
            <p>{tr('desktop.connection.unlockPhoneTurn')}</p>
          </details>
          <div id="connection-candidates">
            {multiple ? (
              <>
                <p>{tr('desktop.connection.choosePhoneWant')}</p>
                <div className="connect-device-choices">{chooseButtons(candidates)}</div>
              </>
            ) : null}
          </div>
          <details id="connection-existing" className="connect-extra" hidden={!others.length}>
            <summary>
              {tr('desktop.connection.useAlreadyConnected')}
              <Icon name="chevron" />
            </summary>
            <div id="connection-existing-phones" className="connect-device-choices">
              {chooseButtons(others)}
            </div>
          </details>
          <p id="connection-usb-error" className="connect-error" role="alert">
            {flow.error}
          </p>
        </section>
        <section id="connection-wireless" hidden={connected || flow.method !== 'wireless'}>
          <div id="connection-qr-setup" className="connect-scan" hidden={!waiting}>
            <div id="wireless-qr" className="connect-qr">
              {waiting && wireless?.qr ? (
                <>
                  <img className="qr" src={wireless.qr} alt={tr('desktop.connection.qrCodeConnect')} />
                  <span id="connection-qr-time">{countdownText}</span>
                </>
              ) : null}
            </div>
            <ol className="connect-steps">
              <li>
                <strong>{tr('desktop.connection.joinWiFi')}</strong>
                <p>{tr('desktop.connection.connectPhoneComputer')}</p>
              </li>
              <li>
                <strong>{tr('desktop.connection.enableWirelessDebugging')}</strong>
                <p>{tr('desktop.connection.phoneSettingsDeveloper')}</p>
              </li>
              <li>
                <strong>{tr('desktop.connection.scanQrCode')}</strong>
                <p>{tr('desktop.connection.tapPairDevice')}</p>
              </li>
            </ol>
          </div>
          <p id="connection-qr-result" className="connect-copy" hidden={waiting}>
            {waiting ? '' : qrHint}
          </p>
          <div className="connect-qr-links">
            <details id="connection-wireless-help" className="connect-extra" hidden={!waiting}>
              <summary>
                {tr('desktop.connection.cantFindWhere')}
                <Icon name="chevron" />
              </summary>
              <p>{tr('desktop.connection.settingsOpenPhone')}</p>
            </details>
            <div id="connection-qr-alternative">
              {qrAlternative ? (
                <Button
                  label={tr('desktop.connection.pairManually')}
                  variant="quiet small"
                  data-testid="connect:manual"
                  onClick={() => manualFlow()}
                />
              ) : null}
            </div>
          </div>
        </section>
        <form
          id="connection-form"
          noValidate
          hidden={connected || flow.method !== 'manual'}
          onSubmit={(event) => {
            event.preventDefault();
            void submitManual(sessionRef.current);
          }}
        >
          <div id="connection-pair-fields" hidden={!pairing}>
            <p>{tr('desktop.connection.wirelessDebuggingPhone')}</p>
            <div className="field">
              <label htmlFor="wireless-host">{tr('desktop.connection.phoneIpHostname')}</label>
              <input
                ref={hostRef}
                id="wireless-host"
                value={manual.host}
                placeholder="192.168.1.10"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="connection-form-error"
                aria-invalid={invalidField === 'wireless-host' ? 'true' : undefined}
                disabled={!!flow.busy}
                onChange={(event) => changeManual('host', event.target.value)}
              />
            </div>
            <div className="connect-manual-ports">
              <div className="field">
                <label htmlFor="wireless-pair-port">{tr('desktop.connection.pairingPort')}</label>
                <input
                  ref={pairPortRef}
                  id="wireless-pair-port"
                  type="number"
                  min="1"
                  max="65535"
                  value={manual.pairPort}
                  placeholder="37001"
                  aria-describedby="connection-form-error"
                  aria-invalid={invalidField === 'wireless-pair-port' ? 'true' : undefined}
                  disabled={!!flow.busy}
                  onChange={(event) => changeManual('pairPort', event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="wireless-code">{tr('desktop.connection.sixDigitPairing')}</label>
                <input
                  ref={codeRef}
                  id="wireless-code"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={manual.code}
                  placeholder="123456"
                  autoComplete="off"
                  aria-describedby="connection-form-error"
                  aria-invalid={invalidField === 'wireless-code' ? 'true' : undefined}
                  disabled={!!flow.busy}
                  onChange={(event) => changeManual('code', event.target.value)}
                />
              </div>
            </div>
          </div>
          <div id="connection-address-fields" hidden={pairing}>
            <p>{tr('desktop.connection.returnMainWireless')}</p>
            <div className="connect-manual-ports">
              <div className="field">
                <label htmlFor="connection-paired-host">{tr('desktop.connection.phoneIpHostname')}</label>
                <input
                  ref={pairedHostRef}
                  id="connection-paired-host"
                  value={manual.pairedHost}
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby="connection-form-error"
                  aria-invalid={invalidField === 'connection-paired-host' ? 'true' : undefined}
                  disabled={!!flow.busy}
                  onChange={(event) => changeManual('pairedHost', event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="wireless-port">{tr('desktop.connection.debuggingConnectionPort')}</label>
                <input
                  ref={portRef}
                  id="wireless-port"
                  type="number"
                  min="1"
                  max="65535"
                  value={manual.port}
                  placeholder="37002"
                  aria-describedby="connection-form-error"
                  aria-invalid={invalidField === 'wireless-port' ? 'true' : undefined}
                  disabled={!!flow.busy}
                  onChange={(event) => changeManual('port', event.target.value)}
                />
              </div>
            </div>
          </div>
          <p id="connection-form-error" className="connect-error" role="alert" hidden={!flow.error}>
            {flow.error}
          </p>
          <button type="submit" hidden>
            {tr('common.connect')}
          </button>
        </form>
        <section id="connection-result" hidden={!connected}>
          <div className="connect-phone-result">
            <Icon name="phone" />
            <div>
              <h3 id="connection-phone-name">{phone ? phoneName(snapshot, phone) : ''}</h3>
              <p id="connection-phone-transport">
                {phone?.transport === 'USB'
                  ? tr('desktop.connection.connectedCable')
                  : tr('desktop.connection.wirelessConnection')}
              </p>
            </div>
          </div>
          <p id="connection-result-error" className="connect-error" role="alert">
            {flow.error}
          </p>
          <section id="connection-lock" className="connect-lock" hidden={!ready}>
            <h3>{tr('common.screenLockPassword')}</h3>
            <div id="connection-unlock-fields">
              {ready ? (
                <>
                  <div className="connect-password-row">
                    <div className="field">
                      <label htmlFor="connection-lock-kind">{tr('common.screenLockType')}</label>
                      <select
                        id="connection-lock-kind"
                        value={kind}
                        onChange={(event) => {
                          setKind(event.target.value as 'pin' | 'password');
                          setPlaceholderOverride(false);
                        }}
                      >
                        <option value="pin">{tr('common.pin')}</option>
                        <option value="password">{tr('common.password')}</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="connection-password">
                        {tr(kind === 'pin' ? 'common.pin' : 'common.password')}
                      </label>
                      <div className="inline">
                        <input
                          ref={passwordRef}
                          id="connection-password"
                          type={revealed ? 'text' : 'password'}
                          autoComplete="new-password"
                          maxLength={64}
                          spellCheck={false}
                          value={password}
                          placeholder={placeholder}
                          onChange={(event) => setPassword(event.target.value)}
                        />
                        <button
                          type="button"
                          className="icon-btn"
                          data-testid="connect:reveal"
                          aria-label={revealed ? tr('common.hidePassword') : tr('common.showPassword')}
                          aria-pressed={revealed}
                          onClick={() => setRevealed(!revealed)}
                        >
                          <Icon name="eye" />
                        </button>
                      </div>
                    </div>
                    <Button
                      label={saveLabel}
                      variant="primary"
                      data-testid="connect:save"
                      disabled={saving}
                      onClick={() => void savePassword()}
                    />
                  </div>
                  <p className="connect-private">{tr('desktop.connection.passwordEncryptedSystem')}</p>
                </>
              ) : null}
            </div>
            <p
              ref={feedbackRef}
              id="connection-lock-status"
              className="connect-lock-status"
              role={feedback.error ? 'alert' : 'status'}
              data-error={feedback.error ? 'true' : 'false'}
            >
              {feedback.text}
            </p>
          </section>
        </section>
      </div>
    </Dialog>
  );
}
