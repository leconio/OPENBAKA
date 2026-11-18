import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { t as tr } from '../../../../i18n/src/index.mjs';
import { now, cleanError } from '../../storage.mjs';
import { channelDescription, validateCredentials } from '../catalog.mjs';
import { createTransport } from '../transports.mjs';
import { chatTaskStatus, chatTaskResult, chatReceiveFailure } from '../task-messages.mjs';
import { terminalStatuses as terminal } from '../../../../shared/src/task-status.mjs';
import { deliveryFailure } from '../delivery.mjs';
import { queueChannelInput, receiveChannelInput } from '../input.mjs';

const conversationKey = (id, peer, sender) =>
  createHash('sha256')
    .update(JSON.stringify([id, peer, sender]))
    .digest('hex');

const emptyRecord = () => ({
  sealed: null,
  accountId: randomUUID(),
  autoConnect: false,
  screenshot: true,
  localFiles: false,
  peers: {},
  sessions: {},
  seen: [],
});

export {
  createHash,
  randomUUID,
  fs,
  path,
  tr,
  now,
  cleanError,
  channelDescription,
  validateCredentials,
  createTransport,
  chatTaskStatus,
  chatTaskResult,
  chatReceiveFailure,
  terminal,
  deliveryFailure,
  queueChannelInput,
  receiveChannelInput,
  conversationKey,
  emptyRecord,
};
