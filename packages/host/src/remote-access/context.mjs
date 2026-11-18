import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { t as tr } from '../../../i18n/src/index.mjs';
import { abortableWait } from '../abortable-wait.mjs';

export const remoteAccessTool = {
  name: 'share_phone',
  description:
    'Send a temporary phone-viewing link to the user in the current authorized channel conversation. Bind the phone first with select_phones. The Agent keeps running while the user watches; clicking Take over pauses the Agent before input is granted. The host sends the actual link privately; do not invent or repeat credentials. Use request_takeover when you need user input on the phone after available saved credentials and automatic recovery have been tried. The link is delivered only to this conversation.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { device: { type: 'string' } },
    required: ['device'],
  },
};

const existing = async (files) => {
  for (const file of files.filter(Boolean))
    if (
      await fs.access(file).then(
        () => true,
        () => false,
      )
    )
      return file;
};

export { fs, path, spawn, randomUUID, delay, tr, abortableWait, existing };
