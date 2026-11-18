import { useEffect, useRef, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { modelApiLabel } from '../lib/models.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { Button, IconButton } from './button.js';
import { Dialog } from './dialog.js';
import { Icon } from './icon.js';

type Header = { id: string; name: string; value: string; enabled: boolean; hasValue?: boolean };
type Model = any;

const defaults: Record<string, string> = {
  'openai-completions': 'https://api.openai.com/v1',
  'openai-responses': 'https://api.openai.com/v1',
  'anthropic-messages': 'https://api.anthropic.com',
};

const presets: Record<string, [string, string]> = {
  deepseek: ['openai-completions', 'https://api.deepseek.com/v1'],
  openai: ['openai-responses', 'https://api.openai.com/v1'],
  anthropic: ['anthropic-messages', 'https://api.anthropic.com'],
  ollama: ['openai-completions', 'http://127.0.0.1:11434/v1'],
  lmstudio: ['openai-completions', 'http://127.0.0.1:1234/v1'],
  gemini: ['openai-completions', 'https://generativelanguage.googleapis.com/v1beta/openai'],
};

const friendly = (error: any) =>
  String(error?.message || error).replace(/^Error invoking remote method .*?: Error: /, '');

export function ModelEditor() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const request = useUiStore((state) => state.modelEditor);
  const setUi = useUiStore((state) => state.setUi);
  const model: Model = request?.id
    ? snapshot?.models?.find((item: any) => item.id === request.id)
    : undefined;
  const guided = request?.guided === true;
  const seed = model || {
    api: 'openai-completions',
    name: '',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
    vision: false,
  };
  const [name, setName] = useState(seed.name || '');
  const [api, setApi] = useState(seed.api || 'openai-completions');
  const [baseUrl, setBaseUrl] = useState(seed.baseUrl || defaults[seed.api || 'openai-completions']);
  const [modelId, setModelId] = useState(seed.model || '');
  const [key, setKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [vision, setVision] = useState(!!seed.vision);
  const [mediaInput, setMediaInput] = useState(seed.mediaInput || 'none');
  const [contextWindow, setContextWindow] = useState(String(seed.contextWindow || 131072));
  const [maxTokens, setMaxTokens] = useState(String(seed.maxTokens || 8192));
  const [makeDefault, setMakeDefault] = useState(
    seed.id === snapshot?.selectedModel || !snapshot?.selectedModel,
  );
  const [headers, setHeaders] = useState<Header[]>(
    (seed.headers || []).map((header: any) => ({
      id: header.id,
      name: header.name,
      value: '',
      enabled: header.enabled !== false,
      hasValue: header.hasValue,
    })),
  );
  const [catalog, setCatalog] = useState<any[]>([]);
  const [discovery, setDiscovery] = useState('');
  const [test, setTest] = useState<{ text: string; error: boolean } | null>(null);
  const [checkToken, setCheckToken] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState('');
  const revision = useRef(0);
  const open = !!request;

  useEffect(() => {
    if (!request) return;
    const current = request.id
      ? (snapshot?.models || []).find((item: any) => item.id === request.id)
      : undefined;
    const seedModel = current || {
      api: 'openai-completions',
      name: '',
      baseUrl: 'https://api.openai.com/v1',
      model: '',
      vision: false,
    };
    setName(seedModel.name || '');
    setApi(seedModel.api || 'openai-completions');
    setBaseUrl(seedModel.baseUrl || defaults[seedModel.api || 'openai-completions']);
    setModelId(seedModel.model || '');
    setKey('');
    setClearKey(false);
    setVision(!!seedModel.vision);
    setMediaInput(seedModel.mediaInput || 'none');
    setContextWindow(String(seedModel.contextWindow || 131072));
    setMaxTokens(String(seedModel.maxTokens || 8192));
    setMakeDefault(seedModel.id === snapshot?.selectedModel || !snapshot?.selectedModel);
    setHeaders(
      (seedModel.headers || []).map((header: any) => ({
        id: header.id,
        name: header.name,
        value: '',
        enabled: header.enabled !== false,
        hasValue: header.hasValue,
      })),
    );
    setCatalog([]);
    setDiscovery('');
    setTest(null);
    setCheckToken('');
    setShowKey(false);
    revision.current++;
  }, [request, snapshot?.selectedModel]);

  if (!open || !snapshot) return null;

  const routeHint = tr('desktop.models.usesEnterProvider', {
    p0:
      api === 'anthropic-messages'
        ? '/v1/messages'
        : api === 'openai-responses'
          ? '/responses'
          : '/chat/completions',
  });

  const invalidate = (clearCatalog = false) => {
    revision.current++;
    setCheckToken('');
    setTest(null);
    if (clearCatalog) {
      setCatalog([]);
      setDiscovery('');
    }
  };

  const payload = () => ({
    id: model?.id,
    name: guided ? model?.name || modelId || modelApiLabel(api) : name || '',
    api,
    baseUrl,
    model: modelId,
    key,
    clearKey,
    vision,
    mediaInput: guided
      ? model?.mediaInput || 'none'
      : api === 'openai-completions'
        ? mediaInput || 'none'
        : 'none',
    contextWindow: guided ? Number(model?.contextWindow || 131072) : Number(contextWindow),
    maxTokens: guided ? Number(model?.maxTokens || 8192) : Number(maxTokens),
    makeDefault: guided ? true : makeDefault,
    checkToken,
    headers: guided
      ? (model?.headers || []).map((header: any) => ({
          id: header.id,
          name: header.name,
          value: '',
          enabled: header.enabled !== false,
        }))
      : headers.map(({ id, name, value, enabled }) => ({ id, name, value, enabled })),
  });

  function adoptMetadata(found: any[], selected: string) {
    const item = found.find((entry) => entry.id === selected);
    if (!item) return;
    if (typeof item.vision === 'boolean') setVision(item.vision);
    if (item.contextWindow) {
      setContextWindow(String(item.contextWindow));
      setMaxTokens((current) => String(Math.min(Number(current), Number(item.contextWindow))));
    }
  }

  async function discover() {
    const current = revision.current;
    setDiscovery(tr('desktop.models.readingAvailableModels'));
    setBusy('list');
    try {
      const result = await host.invoke('model.list', { model: payload() });
      if (current !== revision.current) return;
      const found = result.models || [];
      setCatalog(found);
      const next = modelId || found[0]?.id || '';
      if (!modelId && found.length) setModelId(found[0].id);
      adoptMetadata(found, next);
      setDiscovery(tr('desktop.models.foundModelsChoose', { p0: found.length }));
    } catch (cause: any) {
      if (current === revision.current)
        setDiscovery(tr('desktop.models.readModelList') + ' ' + friendly(cause));
    } finally {
      setBusy('');
    }
  }

  async function testModel() {
    const current = revision.current;
    setBusy('test');
    setTest({ text: tr('desktop.models.checkingConnection'), error: false });
    try {
      const result = await host.invoke('model.test', { model: payload() });
      if (current !== revision.current) return;
      setCheckToken(result.checkToken);
      setTest({
        text: result.verified
          ? tr('desktop.models.connectionCheckPassed')
          : tr('desktop.models.connectionCheckFailed'),
        error: !result.verified,
      });
    } catch (cause: any) {
      if (current === revision.current) setTest({ text: friendly(cause), error: true });
    } finally {
      setBusy('');
    }
  }

  async function save() {
    setBusy('save');
    try {
      const saved = await host.invoke('model.save', payload());
      setUi({ modelEditor: null });
      host.toast(tr('desktop.models.modelConfigurationSaved'));
      request?.onSaved?.(saved);
      await host.refresh();
    } catch (cause: any) {
      setTest({ text: friendly(cause), error: true });
    } finally {
      setBusy('');
    }
  }

  function selectPreset(value: string) {
    const preset = presets[value];
    if (!preset) return;
    setApi(preset[0]);
    setBaseUrl(preset[1]);
    if (value === 'gemini') {
      setMediaInput('gemini');
      setVision(true);
    } else {
      setMediaInput('none');
    }
    if (value === 'deepseek' && !modelId) setModelId('deepseek-chat');
    invalidate(true);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next ? setUi({ modelEditor: null }) : undefined)}
      title={
        guided
          ? tr('desktop.onboarding.guidedTitle')
          : model
            ? tr('desktop.models.editModelConfiguration')
            : tr('desktop.models.addModelConfiguration')
      }
      wide
      type="model"
      closeLabel={tr('desktop.closeDialog')}
      initialFocus="#model-url"
      error={test?.error ? test.text : undefined}
      footer={
        <>
          <Button
            label={tr('common.checkConnection')}
            icon="refresh"
            data-testid="testModel"
            disabled={!!busy}
            onClick={() => void testModel()}
          />
          <Button label={tr('common.cancel')} variant="quiet" onClick={() => setUi({ modelEditor: null })} />
          <Button
            label={tr('common.saveConfiguration')}
            icon="check"
            variant="primary"
            data-testid="saveModel"
            disabled={!!busy}
            onClick={() => void save()}
          />
        </>
      }
    >
      <div id="model-config">
        {guided ? <p className="model-private">{tr('desktop.onboarding.guidedBody')}</p> : null}
        <div className="form-grid">
          {guided ? null : (
            <div className="field">
              <label htmlFor="model-name">{tr('desktop.models.configurationName')}</label>
              <input
                id="model-name"
                value={name}
                maxLength={80}
                placeholder={tr('desktop.models.exampleWorkModel')}
                onChange={(event) => {
                  setName(event.target.value);
                  invalidate();
                }}
              />
            </div>
          )}
          <div className={guided ? 'field full' : 'field'}>
            <label htmlFor="model-provider">{tr('desktop.models.apiType')}</label>
            <select
              id="model-provider"
              value={api}
              onChange={(event) => {
                const next = event.target.value;
                setApi(next);
                if (Object.values(defaults).includes(baseUrl)) setBaseUrl(defaults[next]);
                if (next !== 'openai-completions') setMediaInput('none');
                invalidate(true);
              }}
            >
              <option value="openai-completions">{tr('desktop.models.openaiCompatibleChat')}</option>
              <option value="openai-responses">OpenAI Responses</option>
              <option value="anthropic-messages">Claude · Messages</option>
            </select>
          </div>
          <div className="field full">
            <div className="model-field-heading">
              <label htmlFor="model-url">{tr('common.serviceUrl')}</label>
              <select
                id="model-preset"
                aria-label={tr('desktop.models.commonEndpoints')}
                defaultValue=""
                onChange={(event) => {
                  selectPreset(event.target.value);
                  event.target.value = '';
                }}
              >
                <option value="">{tr('desktop.models.commonEndpoints')}</option>
                <option value="deepseek">DeepSeek</option>
                <option value="openai">OpenAI</option>
                <option value="anthropic">Claude</option>
                <option value="ollama">Ollama</option>
                <option value="lmstudio">LM Studio</option>
                <option value="gemini">Gemini</option>
              </select>
            </div>
            <input
              id="model-url"
              value={baseUrl}
              type="url"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                invalidate(true);
              }}
            />
            <small id="model-route-hint">{routeHint}</small>
          </div>
          <div className="field full">
            <label htmlFor="model-key">API Key</label>
            <div className="inline">
              <input
                id="model-key"
                type={showKey ? 'text' : 'password'}
                autoComplete="new-password"
                value={key}
                placeholder={
                  model?.hasKey ? tr('desktop.models.savedLeaveBlank') : tr('desktop.models.leaveBlankLocal')
                }
                onChange={(event) => {
                  setKey(event.target.value);
                  invalidate(true);
                }}
              />
              <IconButton
                label={tr('desktop.models.showHideNew')}
                icon="eye"
                variant="icon-btn"
                data-testid="model:toggleKey"
                onClick={() => setShowKey(!showKey)}
              />
            </div>
            {model?.hasKey ? (
              <label className="check-line">
                <input
                  type="checkbox"
                  id="model-clear-key"
                  checked={clearKey}
                  onChange={(event) => {
                    setClearKey(event.target.checked);
                    invalidate(true);
                  }}
                />
                {tr('desktop.models.clearSavedKey2')}
              </label>
            ) : null}
          </div>
        </div>
        {guided ? null : (
          <section className="model-headers">
            <div className="model-field-heading">
              <h3>{tr('desktop.models.customHeaders')}</h3>
              <Button
                label={tr('desktop.models.addHeader')}
                icon="plus"
                variant="quiet small"
                data-testid="model:addHeader"
                disabled={headers.length >= 20}
                onClick={() => {
                  setHeaders([...headers, { id: crypto.randomUUID(), name: '', value: '', enabled: true }]);
                  invalidate(true);
                }}
              />
            </div>
            <div id="model-header-rows">
              {headers.map((header) => (
                <div className="model-header-row" data-header-id={header.id} key={header.id}>
                  <input
                    type="checkbox"
                    data-header-enabled
                    checked={header.enabled}
                    aria-label={tr('desktop.models.enableHeader')}
                    onChange={(event) => {
                      setHeaders(
                        headers.map((entry) =>
                          entry.id === header.id ? { ...entry, enabled: event.target.checked } : entry,
                        ),
                      );
                      invalidate(true);
                    }}
                  />
                  <input
                    data-header-name
                    value={header.name}
                    placeholder="X-Client-Id"
                    aria-label={tr('desktop.models.headerName')}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setHeaders(
                        headers.map((entry) =>
                          entry.id === header.id ? { ...entry, name: event.target.value } : entry,
                        ),
                      );
                      invalidate(true);
                    }}
                  />
                  <input
                    data-header-value
                    type="password"
                    value={header.value}
                    placeholder={
                      header.hasValue ? tr('common.savedLeaveBlank') : tr('desktop.models.headerValue')
                    }
                    aria-label={tr('desktop.models.headerValue')}
                    autoComplete="new-password"
                    data-retained={header.hasValue ? 'true' : 'false'}
                    onChange={(event) => {
                      setHeaders(
                        headers.map((entry) =>
                          entry.id === header.id ? { ...entry, value: event.target.value } : entry,
                        ),
                      );
                      invalidate(true);
                    }}
                  />
                  <IconButton
                    label={tr('desktop.models.removeHeader')}
                    icon="close"
                    variant="icon-btn"
                    data-testid="model:removeHeader"
                    onClick={() => {
                      setHeaders(headers.filter((entry) => entry.id !== header.id));
                      invalidate(true);
                    }}
                  />
                </div>
              ))}
            </div>
            <p className="model-private">{tr('desktop.models.systemEncryptsKeys')}</p>
          </section>
        )}
        <section className="model-selection">
          <div className="field">
            <label htmlFor="model-id">{tr('desktop.models.modelId')}</label>
            <div className="inline">
              <input
                id="model-id"
                value={modelId}
                list="model-options"
                autoComplete="off"
                placeholder={tr('desktop.models.chooseDiscoveredModel')}
                onChange={(event) => {
                  setModelId(event.target.value);
                  adoptMetadata(catalog, event.target.value);
                  invalidate();
                }}
              />
              <datalist id="model-options">
                {catalog.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </datalist>
              <Button
                label={tr('desktop.models.discoverModels')}
                icon="refresh"
                data-testid="listModels"
                disabled={!!busy}
                onClick={() => void discover()}
              />
            </div>
            <small id="model-discovery-status" role="status">
              {discovery}
            </small>
          </div>
          <div className="model-capabilities">
            <label className="check-line">
              <input
                type="checkbox"
                id="model-vision"
                checked={vision}
                onChange={(event) => {
                  setVision(event.target.checked);
                  invalidate();
                }}
              />
              {tr('desktop.models.imageInput')}
            </label>
          </div>
          <small id="model-capability-note">{tr('desktop.models.endpointProvideComplete')}</small>
          {guided ? (
            <p className="model-check-note">{tr('desktop.onboarding.guidedDefault')}</p>
          ) : (
            <>
              <details className="model-limits">
                <summary>
                  <Icon name="chevron" />
                  {tr('desktop.models.contextOutputLimits')}
                </summary>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="model-context">{tr('desktop.models.contextWindowTokens')}</label>
                    <input
                      id="model-context"
                      type="number"
                      min={1024}
                      max={4000000}
                      value={contextWindow}
                      onChange={(event) => {
                        setContextWindow(event.target.value);
                        invalidate();
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="model-max-tokens">{tr('desktop.models.maximumOutputTokens')}</label>
                    <input
                      id="model-max-tokens"
                      type="number"
                      min={1}
                      max={4000000}
                      value={maxTokens}
                      onChange={(event) => {
                        setMaxTokens(event.target.value);
                        invalidate();
                      }}
                    />
                  </div>
                </div>
              </details>
              <details className="model-limits">
                <summary>
                  <Icon name="chevron" />
                  {tr('desktop.models.originalAudioVideo')}
                </summary>
                <div className="field">
                  <label htmlFor="model-media-input">{tr('desktop.models.primaryModelMedia')}</label>
                  <select
                    id="model-media-input"
                    value={mediaInput}
                    disabled={api !== 'openai-completions'}
                    onChange={(event) => {
                      setMediaInput(event.target.value);
                      invalidate();
                    }}
                  >
                    <option value="none">{tr('desktop.models.notConfigured')}</option>
                    <option value="openai-audio">{tr('desktop.models.audioChatCompletions')}</option>
                    <option value="gemini">{tr('desktop.models.audioVideoGemini')}</option>
                  </select>
                  <small>{tr('desktop.models.originalFilesUse')}</small>
                  <small>{tr('desktop.models.automaticTranscriptionFrame')}</small>
                </div>
              </details>
              <label className="check-line">
                <input
                  type="checkbox"
                  id="model-default"
                  checked={makeDefault}
                  onChange={(event) => setMakeDefault(event.target.checked)}
                />
                {tr('desktop.models.useDefaultModel')}
              </label>
            </>
          )}
        </section>
        <div
          id="model-test-result"
          className={`notice${test?.error ? ' error' : ''}`}
          role="status"
          hidden={!test}
        >
          {test?.text || ''}
        </div>
        <p className="model-check-note">{tr('desktop.models.checkSendsShort')}</p>
        {guided ? (
          <>
            <p className="model-private">{tr('desktop.onboarding.keyStoredEncrypted')}</p>
            <p className="model-check-note">{tr('desktop.onboarding.guidedAdvanced')}</p>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
