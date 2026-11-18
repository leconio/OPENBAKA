import { useState, type ReactNode } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import {
  nextOnboardingStep,
  onboardingSummary,
  previousOnboardingStep,
} from '../../../../../packages/shared/src/onboarding.mjs';
import { friendlyModel } from '../lib/format.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { Icon } from '../components/icon.js';

const STEPS = ['welcome', 'model', 'phone', 'done'] as const;
type Step = (typeof STEPS)[number];

function Button({
  label,
  iconName,
  primary = false,
  quiet = false,
  small = false,
  link = false,
  disabled = false,
  onClick,
}: {
  label: string;
  iconName?: string;
  primary?: boolean;
  quiet?: boolean;
  small?: boolean;
  link?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className={[primary ? 'primary' : '', quiet ? 'quiet' : '', small ? 'small' : '', link ? 'link' : '']
        .filter(Boolean)
        .join(' ')}
      disabled={disabled}
      onClick={onClick}
    >
      {iconName ? <Icon name={iconName} className="button-icon" /> : null}
      {label ? <span>{label}</span> : null}
    </button>
  );
}

function Row({
  label,
  value,
  tone,
  action,
}: {
  label: string;
  value: string;
  tone: string;
  action?: ReactNode;
}) {
  return (
    <div className="onboarding-summary-row">
      <span className="onboarding-summary-label">{label}</span>
      <span className="onboarding-summary-value">
        <span className={`status-dot ${tone}`} />
        {value}
      </span>
      {action}
    </div>
  );
}

export function OnboardingPage() {
  const snapshot = useHostStore((state) => state.snapshot);
  const host = useHost();
  const [busy, setBusy] = useState<'' | 'model' | 'phone' | 'finish'>('');
  const [progressing, setProgressing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  if (!snapshot) return null;

  const summary = onboardingSummary(snapshot);
  const step: Step = STEPS.includes(snapshot.onboarding?.step) ? snapshot.onboarding.step : 'welcome';
  const completed = new Set<string>(snapshot.onboarding?.completed || []);

  const modelText = (status: string) =>
    status === 'ready'
      ? tr('desktop.onboarding.modelReady')
      : status === 'unverified'
        ? tr('desktop.onboarding.modelUnverified')
        : tr('desktop.onboarding.modelMissing');
  const modelTone = (status: string) => (status === 'ready' ? 'ready' : 'waiting_device');
  const phoneText = (phone: any) =>
    phone.status === 'ready'
      ? tr('desktop.onboarding.phoneReady', { p0: phone.devices.length })
      : phone.status === 'excluded'
        ? tr('desktop.onboarding.phoneExcluded')
        : phone.status === 'unauthorized'
          ? tr('desktop.onboarding.phoneUnauthorized')
          : phone.status === 'offline'
            ? tr('desktop.onboarding.phoneOffline')
            : tr('desktop.onboarding.phoneMissing');
  const deviceName = (serial: string) => {
    const aliases = snapshot.settings?.aliases || {};
    if (aliases[serial]) return aliases[serial];
    const devices = snapshot.devices || [];
    const index = devices.findIndex((device: any) => device.serial === serial);
    const phone = devices[index];
    if (
      phone?.model &&
      phone.model !== serial &&
      devices.filter((device: any) => device.model === phone.model).length === 1
    )
      return phone.model;
    return index >= 0 ? tr('common.phone', { p0: index + 1 }) : tr('common.phones');
  };
  const stepState = (id: Step) => {
    const index = STEPS.indexOf(id),
      current = STEPS.indexOf(step);
    if (id === 'welcome') {
      if (index < current) return 'done';
      return id === step ? 'current' : 'next';
    }
    if (id === 'done') return id === step ? 'current' : 'next';
    const ready =
      completed.has(id) ||
      (id === 'model' && summary.model.status === 'ready') ||
      (id === 'phone' && summary.phone.status === 'ready');
    if (id !== step && ready) return 'done';
    return id === step ? 'current' : 'next';
  };

  const apply = (next: any) => {
    if (next?.settings) useHostStore.getState().setSnapshot(next);
  };
  const friendly = (value: any) =>
    String(value?.message || value).replace(/^Error invoking remote method .*?: Error: /, '');
  const completedSteps = () => {
    const set = new Set<string>(snapshot.onboarding?.completed || []);
    if (summary.model.status === 'ready') set.add('model');
    else set.delete('model');
    if (summary.phone.status === 'ready') set.add('phone');
    else set.delete('phone');
    return [...set];
  };
  const firstIncomplete = (): Step =>
    summary.model.status !== 'ready' ? 'model' : summary.phone.status !== 'ready' ? 'phone' : 'done';

  async function saveProgress(next: Step) {
    if (progressing) return;
    setProgressing(true);
    try {
      apply(
        await host.invoke('onboarding.progress', {
          step: next,
          completed: completedSteps(),
        }),
      );
      host.refresh();
      requestAnimationFrame(() => document.getElementById('onboarding-title')?.focus());
    } finally {
      setProgressing(false);
    }
  }

  async function finish(skipped: boolean) {
    if (busy) return;
    setBusy('finish');
    try {
      apply(await host.invoke('onboarding.done', { skipped, completed: completedSteps() }));
      host.resetWorkbench();
      await host.navigate('workbench', undefined, '');
    } catch (cause) {
      setError(friendly(cause));
    } finally {
      setBusy('');
    }
  }

  async function checkModel() {
    const model = (snapshot.models || []).find((item: any) => item.id === snapshot.selectedModel);
    if (!model) {
      setError(tr('desktop.onboarding.modelMissing'));
      return;
    }
    setBusy('model');
    setError('');
    setNotice('');
    try {
      const result = await host.invoke('model.checkSaved', { id: model.id });
      if (result.verified) setNotice(tr('desktop.onboarding.modelReady'));
      else setError(tr('desktop.onboarding.modelCheckNotPassed'));
      await host.refresh();
    } catch (cause) {
      setError(tr('desktop.onboarding.modelCheckFailed', { p0: friendly(cause) }));
    } finally {
      setBusy('');
    }
  }

  async function refreshPhones() {
    setBusy('phone');
    setError('');
    setNotice('');
    try {
      await host.invoke('device.refresh');
      await host.refresh();
    } catch (cause) {
      setError(friendly(cause));
    } finally {
      setBusy('');
    }
  }

  const openModel = () =>
    host.openModel({
      onSaved: () => setNotice(tr('desktop.onboarding.modelSaved')),
    });
  const openConnection = (method: 'usb' | 'wireless') => host.openConnection(method);
  const go = (page: string, section?: string) => void host.navigate(page, section);

  const labels: Record<Step, string> = {
    welcome: tr('desktop.onboarding.stepWelcome'),
    model: tr('desktop.onboarding.stepModel'),
    phone: tr('desktop.onboarding.stepPhone'),
    done: tr('desktop.onboarding.stepDone'),
  };
  const stepHints: Record<Step, string> = {
    welcome: '',
    model: modelText(summary.model.status),
    phone: phoneText(summary.phone),
    done: '',
  };
  const model = summary.model.model;

  const body = (
    <>
      {step === 'welcome' ? (
        <>
          <p className="onboarding-lede">{tr('desktop.onboarding.welcomeBody')}</p>
          <div className="onboarding-overview">
            <div className="onboarding-overview-row">
              <span className={`status-dot ${modelTone(summary.model.status)}`} />
              <div>
                <strong>{tr('desktop.onboarding.stepModel')}</strong>
                <p>{modelText(summary.model.status)}</p>
              </div>
            </div>
            <div className="onboarding-overview-row">
              <span
                className={`status-dot ${summary.phone.status === 'ready' ? 'ready' : 'waiting_device'}`}
              />
              <div>
                <strong>{tr('desktop.onboarding.stepPhone')}</strong>
                <p>{phoneText(summary.phone)}</p>
              </div>
            </div>
          </div>
        </>
      ) : null}
      {step === 'model' ? (
        <>
          <p className="onboarding-lede">{tr('desktop.onboarding.modelBody')}</p>
          <div className="onboarding-status">
            <div className="onboarding-status-head">
              <span className={`status-dot ${modelTone(summary.model.status)}`} />
              <strong>{model ? friendlyModel(model) : tr('desktop.onboarding.modelMissing')}</strong>
              {model ? <span className="onboarding-badge">{modelText(summary.model.status)}</span> : null}
            </div>
            {model ? (
              <p className="onboarding-meta mono">
                {model.model}
                <br />
                {model.baseUrl}
              </p>
            ) : null}
            <div className="onboarding-actions">
              <Button
                label={model ? tr('desktop.onboarding.replaceModel') : tr('desktop.onboarding.addModel')}
                iconName="plus"
                small={!!model}
                primary={!model}
                onClick={openModel}
              />
              {model ? (
                <Button
                  label={
                    busy === 'model'
                      ? tr('desktop.onboarding.checkingModel')
                      : tr('desktop.onboarding.checkModel')
                  }
                  iconName="refresh"
                  small
                  disabled={busy === 'model'}
                  onClick={checkModel}
                />
              ) : null}
            </div>
          </div>
          <p className="onboarding-note">{tr('desktop.onboarding.modelCheckNote')}</p>
          <div className="onboarding-links">
            <Button
              label={tr('desktop.onboarding.moreModelSettings')}
              link
              onClick={() => go('settings', 'models')}
            />
          </div>
        </>
      ) : null}
      {step === 'phone' ? (
        <>
          <p className="onboarding-lede">{tr('desktop.onboarding.phoneBody')}</p>
          <div className="onboarding-status">
            <div className="onboarding-status-head">
              <span
                className={`status-dot ${summary.phone.status === 'ready' ? 'ready' : 'waiting_device'}`}
              />
              <strong>{phoneText(summary.phone)}</strong>
            </div>
            {summary.phone.devices.map((device: any) => (
              <div className="onboarding-phone" key={device.serial}>
                <span>{deviceName(device.serial)}</span>
                <span className="onboarding-badge">
                  {device.transport === 'USB'
                    ? tr('desktop.onboarding.phoneTransportUsb')
                    : tr('desktop.onboarding.phoneTransportWireless')}
                </span>
              </div>
            ))}
            <div className="onboarding-actions">
              <Button
                label={tr('desktop.onboarding.connectUsb')}
                iconName="phone"
                small
                primary
                onClick={() => openConnection('usb')}
              />
              <Button
                label={tr('desktop.onboarding.connectWireless')}
                iconName="wifi"
                small
                onClick={() => openConnection('wireless')}
              />
              <Button
                label={
                  busy === 'phone'
                    ? tr('desktop.onboarding.refreshingPhones')
                    : tr('desktop.onboarding.refreshPhones')
                }
                iconName="refresh"
                quiet
                small
                disabled={busy === 'phone'}
                onClick={refreshPhones}
              />
            </div>
          </div>
          <p className="onboarding-note">{tr('desktop.onboarding.phoneLater')}</p>
          <div className="onboarding-links">
            <Button label={tr('desktop.onboarding.managePhones')} link onClick={() => go('devices')} />
          </div>
        </>
      ) : null}
      {step === 'done' ? (
        <>
          <p className="onboarding-lede">{tr('desktop.onboarding.doneBody')}</p>
          <div className="onboarding-summary" role="list">
            <Row
              label={tr('desktop.onboarding.stepModel')}
              value={modelText(summary.model.status)}
              tone={modelTone(summary.model.status)}
              action={<Button label={tr('common.edit')} link onClick={() => void saveProgress('model')} />}
            />
            <Row
              label={tr('desktop.onboarding.stepPhone')}
              value={phoneText(summary.phone)}
              tone={summary.phone.status === 'ready' ? 'ready' : 'waiting_device'}
              action={<Button label={tr('common.edit')} link onClick={() => void saveProgress('phone')} />}
            />
          </div>
          {summary.model.status === 'missing' ? (
            <p className="onboarding-warning" role="status">
              {tr('desktop.onboarding.modelWarning')}
            </p>
          ) : summary.model.status === 'unverified' ? (
            <p className="onboarding-warning" role="status">
              {tr('desktop.onboarding.modelUnverifiedWarning')}
            </p>
          ) : null}
          {summary.phone.status !== 'ready' ? (
            <p className="onboarding-warning" role="status">
              {summary.phone.status === 'excluded'
                ? tr('desktop.onboarding.phoneExcludedWarning')
                : tr('desktop.onboarding.phoneWarning')}
            </p>
          ) : null}
        </>
      ) : null}
      {notice ? (
        <p className="onboarding-notice" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="onboarding-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="onboarding-footer">
        {step === 'welcome' ? (
          <div className="onboarding-footer-actions">
            <Button label={tr('desktop.onboarding.direct')} quiet onClick={() => void finish(true)} />
            <Button
              label={tr('desktop.onboarding.start')}
              iconName="arrow"
              primary
              onClick={() => void saveProgress(firstIncomplete())}
            />
          </div>
        ) : (
          <>
            <Button
              label={tr('desktop.onboarding.back')}
              iconName="back"
              quiet
              onClick={() => void saveProgress(previousOnboardingStep(step) as Step)}
            />
            <div className="onboarding-footer-actions">
              {step === 'done' ? (
                <Button
                  label={tr('desktop.onboarding.finish')}
                  iconName="check"
                  primary
                  disabled={busy === 'finish'}
                  onClick={() => void finish(false)}
                />
              ) : (
                <Button
                  label={tr('desktop.onboarding.next')}
                  iconName="arrow"
                  primary
                  disabled={progressing}
                  onClick={() => void saveProgress(nextOnboardingStep(step) as Step)}
                />
              )}
            </div>
          </>
        )}
      </div>
    </>
  );

  const heading =
    step === 'welcome'
      ? tr('desktop.onboarding.welcomeTitle')
      : step === 'model'
        ? tr('desktop.onboarding.modelTitle')
        : step === 'phone'
          ? tr('desktop.onboarding.phoneTitle')
          : tr('desktop.onboarding.doneTitle');

  return (
    <section className="page onboarding-page">
      <div className="onboarding-layout">
        <nav className="onboarding-steps" aria-label={tr('desktop.onboarding.stepsLabel')}>
          {STEPS.map((id, index) => {
            const state = stepState(id);
            return (
              <button
                key={id}
                type="button"
                className="onboarding-step"
                aria-current={id === step ? 'step' : 'false'}
                onClick={() => void saveProgress(id)}
              >
                <span className="onboarding-step-mark" data-state={state} aria-hidden="true">
                  {state === 'done' ? (
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m5 12 4 4L19 6" />
                    </svg>
                  ) : (
                    index + 1
                  )}
                </span>
                <span className="onboarding-step-copy">
                  <strong>{labels[id]}</strong>
                  {stepHints[id] ? <small>{stepHints[id]}</small> : null}
                </span>
              </button>
            );
          })}
        </nav>
        <div className="onboarding-panel">
          <h1 id="onboarding-title" tabIndex={-1}>
            {heading}
          </h1>
          {body}
        </div>
      </div>
    </section>
  );
}
