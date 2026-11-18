import { t as tr } from '../../../i18n/src/index.mjs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import QRCode from 'qrcode';
import { setTimeout as delay } from 'node:timers/promises';
import { cleanError, now } from '../storage.mjs';
import { chatTaskStatus, chatTaskResult, chatReceiveFailure } from '../channels/task-messages.mjs';
import { attachmentBytes, ATTACHMENT_MAX_BYTES } from '../attachments.mjs';
import { randomUUID } from 'node:crypto';
import { terminalStatuses as terminal } from '../../../shared/src/task-status.mjs';
import { deliveryFailure } from '../channels/delivery.mjs';
import { queueChannelInput, receiveChannelInput } from '../channels/input.mjs';

const require = createRequire(import.meta.url);

const directory = path.dirname(require.resolve('@xmanrui/dsh-im/package.json'));

const upstream = await import(pathToFileURL(path.join(directory, 'src/channels/weixin/weixin-api.mjs')).href);

export {
  tr,
  createRequire,
  pathToFileURL,
  path,
  QRCode,
  delay,
  cleanError,
  now,
  chatTaskStatus,
  chatTaskResult,
  chatReceiveFailure,
  attachmentBytes,
  ATTACHMENT_MAX_BYTES,
  randomUUID,
  terminal,
  deliveryFailure,
  queueChannelInput,
  receiveChannelInput,
  require,
  directory,
  upstream,
};
