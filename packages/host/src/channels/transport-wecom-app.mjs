import { upstream, chunks } from './transport-utils.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';

export async function createWecomAppTransport(credentials, context, dependencies = {}) {
  const load = dependencies.upstream || upstream;
  const { WecomAppCallbackServer } = await load('wecom-app/callback-server.mjs');
  const { WecomAppApi, createUserCrypto } = await load('wecom-app/wecom-app-api.mjs');
  const api = dependencies.api || new WecomAppApi({ ...credentials, logger: context.logger });
  const server =
    dependencies.server ||
    new WecomAppCallbackServer({
      host: '127.0.0.1',
      port: Number(credentials.callbackPort || 30987),
      logger: context.logger,
    });
  const route = {
    botId: 'kakabaka',
    callbackSecret: context.accountId,
    cryptoFor: () => createUserCrypto({ ...credentials, encodingAESKey: credentials.encodingAESKey }),
    streamEnabled: () => false,
    onInbound: async ({ kind, message }) => {
      if (context.signal.aborted || kind !== 'message' || !message.from?.userid) return;
      context.status('connected', { account: `${tr('host.channels.wecomApp')} · ${credentials.agentId}` });
      const sender = message.from.userid;
      await context.receive({
        id: String(message.msgid || ''),
        peerId: message.chatid || sender,
        senderId: sender,
        group: !!message.chatid,
        text: message.text?.content || message.recognition || '',
        label: `${tr('host.channels.wecom')} · ${sender.slice(-6)}`,
        route: { userId: sender },
        attachments: message.mediaId
          ? [
              {
                name:
                  message.msgtype === 'image'
                    ? 'image.jpg'
                    : message.msgtype === 'voice'
                      ? 'voice.amr'
                      : message.msgtype === 'video'
                        ? 'video.mp4'
                        : message.fileName || 'attachment',
                mimeType:
                  message.msgtype === 'image'
                    ? 'image/jpeg'
                    : message.msgtype === 'voice'
                      ? 'audio/amr'
                      : message.msgtype === 'video'
                        ? 'video/mp4'
                        : undefined,
                load: ({ signal }) => api.downloadMedia({ mediaId: message.mediaId, signal }),
              },
            ]
          : [],
      });
    },
  };
  return {
    async start() {
      await api.health(context.signal);
      server.registerRoute(route);
      await server.start();
      context.status('waiting_callback', {
        callbackUrl: `${credentials.callbackBase || `http://127.0.0.1:${credentials.callbackPort || 30987}`}${server.routePath(route)}`,
      });
    },
    async sendText(target, text) {
      for (const content of chunks(text, 1000))
        await api.sendText({ userId: target.userId, content, signal: context.signal });
    },
    sendFile: (target, file) =>
      api.sendArtifactFile({
        userId: target.userId,
        kind: file.kind === 'image' ? 'image' : 'file',
        bytes: file.bytes,
        filename: file.fileName,
        signal: context.signal,
      }),
    async stop() {
      await server.stop();
    },
  };
}
