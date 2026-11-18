import { t as tr } from '../../../../../packages/i18n/src/index.mjs';

export function modelApiLabel(api: string) {
  return api === 'anthropic-messages'
    ? 'Claude Messages'
    : api === 'openai-responses'
      ? 'OpenAI Responses'
      : tr('desktop.models.openaiCompatible');
}
