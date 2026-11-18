import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useSettingsDraft } from '../state/settings-drafts.js';
import { Button } from '../components/button.js';

const defaults = {
  enabled: false,
  provider: 'ollama',
  endpoint: '',
  model: '',
  timeoutMs: 2500,
  minProbability: 0.9,
};

const clean = (value: any) => ({
  enabled: !!value?.enabled,
  provider: value?.provider || 'ollama',
  endpoint: value?.endpoint || '',
  model: value?.model || '',
  timeoutMs: value?.timeoutMs ?? 2500,
  minProbability: value?.minProbability ?? 0.9,
  key: '',
  clearKey: false,
});
type DecisionDraft = ReturnType<typeof clean>;
type DecisionAction = 'save' | 'test' | 'reset' | 'disable';

const placeholders: Record<string, [string, string]> = {
  ollama: ['http://127.0.0.1:11434/v1/systemone', 'clef:cloud'],
  cloudflare: ['https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/run/@cf/cloudflare/clef', 'clef'],
  typesafe: ['https://api.typesafe.ai/v1/systemone', 'jev-latest'],
  custom: ['https://your-service.example/v1/systemone', tr('desktop.models.enterModelId')],
};

const userError = (error: any) =>
  String(error?.message || error).replace(/^Error invoking remote method .*?: Error: /, '');

export function DecisionSection() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const { draft, setDraft, clearSavedDraft } = useSettingsDraft<DecisionDraft>('decision');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ action: DecisionAction; promise: Promise<void> } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const saved = snapshot?.decisionModel || defaults;
  const current = draft || clean(saved);
  const enabled = current.enabled;
  const hint = placeholders[current.provider] || placeholders.custom;
  const update = (key: string, value: any) => {
    setDraft({ ...current, [key]: value });
    setMessage(tr('desktop.models.changesPendingSave'));
    setError(false);
  };

  function toggle(next: boolean) {
    if (pending.current) return;
    if (next) {
      setDraft({ ...clean(saved), enabled: true });
      setMessage('');
      setError(false);
      return;
    }
    void run('disable');
  }

  function run(action: DecisionAction, onLeave = false): Promise<void> {
    // A connection check uses a copy of the form and can finish independently.
    if (pending.current && !(onLeave && pending.current.action === 'test')) return pending.current.promise;
    if (action === 'reset') {
      setDraft();
      setMessage('');
      setError(false);
      return Promise.resolve();
    }
    if (onLeave) {
      if (!draft || !enabled) return Promise.resolve();
      if (JSON.stringify(draft) === JSON.stringify(clean(saved))) {
        clearSavedDraft(draft);
        return Promise.resolve();
      }
      if (!current.endpoint.trim() || !current.model.trim()) {
        host.toast(tr('desktop.settingsDraftKept'));
        return Promise.resolve();
      }
    }
    const disabledDraft = action === 'disable' ? { ...current, enabled: false } : undefined;
    if (disabledDraft) setDraft(disabledDraft);
    setBusy(true);
    setError(false);
    setMessage(tr('common.working'));
    const promise = Promise.resolve()
      .then(async () => {
        if (action === 'test') {
          const result = await host.invoke('decision.test', current);
          if (pending.current?.promise === promise)
            setMessage(tr('desktop.models.decisionCheckPassed', { p0: result.durationMs }));
        } else {
          await host.invoke('decision.save', disabledDraft ? { ...clean(saved), enabled: false } : current);
          await host.refresh();
          const committed = disabledDraft || draft;
          if (committed) clearSavedDraft(committed);
          setMessage(
            tr(disabledDraft ? 'desktop.models.disabledFuturePhone' : 'desktop.models.savedFutureMessages'),
          );
        }
      })
      .catch((cause) => {
        if (pending.current?.promise !== promise) return;
        if (disabledDraft) setDraft(draft);
        setMessage(userError(cause));
        setError(true);
        if (onLeave) host.toast(tr('desktop.settingsDraftKept'));
      })
      .finally(() => {
        if (pending.current?.promise !== promise) return;
        pending.current = null;
        setBusy(false);
      });
    pending.current = { action, promise };
    return promise;
  }

  const saveRef = useRef(run);
  saveRef.current = run;
  useEffect(() => {
    host.registerSettingsSave('models', () => saveRef.current('save', true));
    return () => host.registerSettingsSave('models', null);
  }, [host]);
  if (!snapshot) return null;

  const input = (
    id: string,
    title: string,
    value: any,
    type = 'text',
    attrs: InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <div className="field">
      <label htmlFor={`decision-${id}`}>{title}</label>
      <input
        id={`decision-${id}`}
        type={type}
        value={value ?? ''}
        onChange={(event) =>
          update(
            id,
            type === 'number'
              ? event.target.value === ''
                ? null
                : event.target.valueAsNumber
              : event.target.value,
          )
        }
        {...attrs}
      />
    </div>
  );

  return (
    <section className="settings-group decision-settings" aria-label={tr('common.decisionModel')}>
      <div className="setting-row">
        <div>
          <label htmlFor="decision-enabled">{tr('desktop.models.enableDecisionModel')}</label>
          <p id="decision-toggle-help">{tr('desktop.models.enableSaveConfiguration')}</p>
        </div>
        <input
          id="decision-enabled"
          type="checkbox"
          aria-describedby="decision-toggle-help"
          aria-controls="decision-fields"
          aria-expanded={enabled}
          checked={enabled}
          disabled={busy}
          onChange={(event) => void toggle(event.target.checked)}
        />
      </div>
      <div className="decision-details">
        <p className="decision-intro">{tr('desktop.models.useModelsClef')}</p>
        <dl className="decision-explainer">
          <div>
            <dt>{tr('desktop.models.benefits')}</dt>
            <dd>{tr('desktop.models.usefulAmbiguousTargets')}</dd>
          </div>
          <div>
            <dt>{tr('desktop.models.tradeoffs')}</dt>
            <dd>{tr('desktop.models.addsRequestService')}</dd>
          </div>
        </dl>
        <p className="decision-policy">{tr('desktop.models.codeLocatesExplicit')}</p>
      </div>
      {enabled ? (
        <fieldset
          id="decision-fields"
          className="decision-fields"
          aria-label={tr('desktop.models.decisionModelConfiguration')}
          disabled={busy}
        >
          <div className="field">
            <label htmlFor="decision-provider">{tr('desktop.models.service')}</label>
            <select
              id="decision-provider"
              value={current.provider}
              onChange={(event) => update('provider', event.target.value)}
            >
              <option value="ollama">{tr('desktop.models.ollamaServeClef')}</option>
              <option value="cloudflare">Cloudflare Workers AI（Clef）</option>
              <option value="typesafe">TypeSafe（Jev）</option>
              <option value="custom">{tr('desktop.models.systemOneCompatible')}</option>
            </select>
          </div>
          {input('endpoint', tr('desktop.models.fullEndpointUrl'), current.endpoint, 'url', {
            placeholder: hint[0],
            autoComplete: 'off',
            spellCheck: false,
            'aria-describedby': 'decision-endpoint-help',
          })}
          <p id="decision-endpoint-help" className="inline-help">
            {tr('desktop.models.enterFullPost')}
          </p>
          {input('model', tr('desktop.models.modelId'), current.model, 'text', {
            placeholder: hint[1],
            autoComplete: 'off',
            spellCheck: false,
          })}
          {input('key', 'API Key', current.key, 'password', {
            placeholder:
              saved.hasKey && current.endpoint === saved.endpoint
                ? tr('common.savedLeaveBlank')
                : tr('desktop.models.optionalLocalServices'),
            autoComplete: 'new-password',
            'aria-describedby': 'decision-key-help',
          })}
          <p id="decision-key-help" className="inline-help">
            {tr('desktop.models.keysEncryptedComputer')}
          </p>
          {saved.hasKey ? (
            <label className="check-line">
              <input
                id="decision-clearKey"
                type="checkbox"
                checked={!!current.clearKey}
                onChange={(event) => update('clearKey', event.target.checked)}
              />
              {tr('desktop.models.clearSavedKey')}
            </label>
          ) : null}
          <details className="advanced-section" data-detail="decision-advanced">
            <summary>{tr('desktop.models.moreOptions')}</summary>
            <div className="decision-limits">
              {input('timeoutMs', tr('desktop.models.requestTimeoutMs'), current.timeoutMs, 'number', {
                min: 500,
                max: 10000,
                step: 100,
              })}
              {input(
                'minProbability',
                tr('desktop.models.minimumSelectionProbability'),
                current.minProbability,
                'number',
                { min: 0.5, max: 1, step: 0.01 },
              )}
            </div>
            <p className="inline-help">{tr('desktop.models.selectionProbabilityControls')}</p>
          </details>
          <p className="decision-privacy">{tr('desktop.models.enabledCurrentInterface')}</p>
          <div className="actions wrap">
            <Button
              label={busy ? tr('common.working') : tr('common.saveConfiguration')}
              variant="primary"
              data-testid="decision:save"
              disabled={busy}
              onClick={() => void run('save')}
            />
            <Button
              label={tr('common.checkConnection')}
              icon="refresh"
              data-testid="decision:test"
              disabled={busy}
              onClick={() => void run('test')}
            />
            <Button
              label={tr('desktop.models.discardChanges')}
              variant="quiet"
              data-testid="decision:reset"
              disabled={busy}
              onClick={() => void run('reset')}
            />
          </div>
        </fieldset>
      ) : null}
      <p
        id="decision-status"
        className={`save-status${error ? ' error' : ''}`}
        role={error ? 'alert' : 'status'}
      >
        {message || (draft ? tr('desktop.models.changesPendingSave') : '')}
      </p>
    </section>
  );
}
