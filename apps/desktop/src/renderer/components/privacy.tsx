import { useState } from 'react';
import { t as tr, getLocale } from '../../../../../packages/i18n/src/index.mjs';
import { privacyPolicy } from '../../../../../packages/shared/src/privacy-policy.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { Button } from './button.js';
import { Dialog } from './dialog.js';

function PolicyArticle() {
  const snapshot = useHostStore((state) => state.snapshot);
  const policy = privacyPolicy(getLocale(), snapshot?.distribution || {});
  return (
    <article className="privacy-policy">
      <p className="muted">{policy.revision}</p>
      {policy.sections.map(([heading, body]) => (
        <section key={heading}>
          <h3>{heading}</h3>
          <p>{body}</p>
        </section>
      ))}
    </article>
  );
}

function ReportDialog({ open }: { open: boolean }) {
  const host = useHost();
  const setUi = useUiStore((state) => state.setUi);
  const snapshot = useHostStore((state) => state.snapshot);
  const [text, setText] = useState('');
  const close = () => {
    setUi({ reportAIOpen: false });
    setText('');
  };
  async function send() {
    try {
      await host.invoke('app.reportContent', { text });
      close();
      host.toast(tr('desktop.reportAIEmailOpened'));
    } catch (cause) {
      host.reportError(cause);
    }
  }
  async function copy() {
    try {
      await host.invoke('app.copy', { text: `OPENBAKA ${snapshot?.appVersion || ''}\n\n${text.trim()}` });
      host.toast(tr('desktop.reportAICopied'));
    } catch (cause) {
      host.reportError(cause);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next ? close() : undefined)}
      title={tr('desktop.reportAIContent')}
      type="report-ai"
      className="report-ai"
      footer={
        <>
          <Button label={tr('common.cancel')} variant="quiet" onClick={close} />
          <Button
            label={tr('desktop.reportAICopy')}
            data-testid="reportAICopy"
            disabled={!text.trim()}
            onClick={() => void copy()}
          />
          <Button
            label={tr('desktop.reportAIEmailDraft')}
            variant="primary"
            data-testid="reportAIMail"
            disabled={!text.trim()}
            onClick={() => void send()}
          />
        </>
      }
    >
      <p>{tr('desktop.reportAIHint')}</p>
      <label htmlFor="ai-report">{tr('desktop.reportAIDescription')}</label>
      <textarea
        id="ai-report"
        rows={6}
        maxLength={2000}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <p className="muted">{tr('desktop.reportAIEmailNote')}</p>
      <p>{snapshot?.distribution?.supportEmail || ''}</p>
    </Dialog>
  );
}

export function PrivacyDialogs() {
  const consent = useUiStore((state) => state.dataSharingConsent);
  const policyOpen = useUiStore((state) => state.privacyPolicyOpen);
  const reportOpen = useUiStore((state) => state.reportAIOpen);
  const setUi = useUiStore((state) => state.setUi);
  function finish(value: boolean) {
    consent?.resolve(value);
    setUi({ dataSharingConsent: null });
  }
  return (
    <>
      <Dialog
        open={!!consent}
        onOpenChange={(next) => (!next ? finish(false) : undefined)}
        title={tr('desktop.dataSharingConsentTitle')}
        type="privacy-consent"
        className="privacy-consent"
        footer={
          <>
            <Button label={tr('common.cancel')} variant="quiet" onClick={() => finish(false)} />
            <Button
              label={tr('desktop.dataSharingAllow')}
              variant="primary"
              data-testid="acceptDataSharing"
              onClick={() => finish(true)}
            />
          </>
        }
      >
        <p>{tr('desktop.dataSharingConsentBody')}</p>
        <ul className="privacy-services">
          {(consent?.services || []).map((service) => (
            <li key={`${service.role}:${service.endpoint}:${service.model}`}>
              <strong>
                {service.role === 'decision'
                  ? tr('desktop.dataSharingDecisionModel')
                  : tr('desktop.mainModel')}
              </strong>
              <span>{service.model}</span>
              <span>{service.endpoint}</span>
            </li>
          ))}
        </ul>
        <p>{tr('desktop.dataSharingCloudNote')}</p>
        <p>{tr('desktop.dataSharingRevokeHint')}</p>
        <details className="privacy-details">
          <summary>{tr('desktop.dataSharingReadPolicy')}</summary>
          <PolicyArticle />
        </details>
      </Dialog>
      <Dialog
        open={policyOpen}
        onOpenChange={(next) => setUi({ privacyPolicyOpen: next })}
        title={tr('desktop.privacyPolicy')}
        type="privacy"
        wide
        footer={
          <Button
            label={tr('common.close')}
            variant="primary"
            onClick={() => setUi({ privacyPolicyOpen: false })}
          />
        }
      >
        <PolicyArticle />
      </Dialog>
      <ReportDialog open={reportOpen} />
    </>
  );
}
