import { Store } from '../storage.mjs';
import { upstream, chunks, timeout, peerLabel } from './transport-utils.mjs';

export async function encryptedWhatsappAuth(sdk, context) {
  const store = new Store(context.dataDir);
  const saved = await store.load();
  const snapshot = saved?.sealed
    ? JSON.parse(await context.vault.open(saved.sealed), sdk.BufferJSON.reviver)
    : {};
  const creds = snapshot.creds || sdk.initAuthCreds(),
    keyData = snapshot.keys || {};
  let saving = Promise.resolve();
  const persist = () => {
    const text = JSON.stringify({ creds, keys: keyData }, sdk.BufferJSON.replacer);
    saving = saving.catch(() => {}).then(async () => store.save({ sealed: await context.vault.seal(text) }));
    return saving;
  };
  return {
    state: {
      creds,
      keys: {
        async get(type, ids) {
          const result = {};
          for (const id of ids) {
            let value = keyData[`${type}:${id}`];
            if (value && type === 'app-state-sync-key')
              value = sdk.proto.Message.AppStateSyncKeyData.fromObject(value);
            if (value) result[id] = value;
          }
          return result;
        },
        async set(values) {
          for (const [type, entries] of Object.entries(values))
            for (const [id, value] of Object.entries(entries)) {
              if (value) keyData[`${type}:${id}`] = value;
              else delete keyData[`${type}:${id}`];
            }
          await persist();
        },
      },
    },
    saveCreds: persist,
  };
}

export async function createWhatsappTransport(_credentials, context, dependencies = {}) {
  const sdk = dependencies.sdk || (await import('@whiskeysockets/baileys'));
  const { createWhatsappWebSession } = await (dependencies.upstream || upstream)(
    'whatsapp/whatsapp-web-session.mjs',
  );
  const QRCode = dependencies.QRCode || (await import('qrcode')).default;
  const marker = '🤖 OPENBAKA\n';
  let session, account;
  return {
    async start() {
      session = await createWhatsappWebSession({
        authDir: context.dataDir,
        signal: context.signal,
        logger: context.logger,
        loadAuthState: () => encryptedWhatsappAuth(sdk, context),
        onQr: (value) => {
          QRCode.toDataURL(value, { width: 280, margin: 2 })
            .then((image) => context.qr(image))
            .catch((error) => context.status('failed', { error }));
        },
        onDisconnect: ({ error }) => context.status('failed', { error }),
        onMessage: async (message) => {
          if (!account || context.signal.aborted) return;
          const jid = message.key?.remoteJid;
          if (!jid || jid === 'status@broadcast') return;
          const group = jid.endsWith('@g.us');
          const selfIds = [account, session.socket.user?.id, session.socket.user?.lid]
            .filter(Boolean)
            .map(sdk.jidNormalizedUser);
          if (
            message.key.fromMe &&
            !group &&
            ![jid, message.key.remoteJidAlt]
              .filter(Boolean)
              .some((value) => selfIds.includes(sdk.jidNormalizedUser(value)))
          )
            return;
          let body = message.message;
          body = body?.ephemeralMessage?.message || body?.viewOnceMessage?.message || body;
          const media =
            body?.imageMessage ||
            body?.documentMessage ||
            body?.audioMessage ||
            body?.videoMessage ||
            body?.stickerMessage;
          const text = body?.conversation || body?.extendedTextMessage?.text || media?.caption || '';
          if ((!text && !media) || text.startsWith(marker.trim())) return;
          const senderId = sdk.jidNormalizedUser(message.key.participant || jid);
          const info = body.extendedTextMessage?.contextInfo || media?.contextInfo;
          const quoted = info?.quotedMessage;
          const quotedText =
            quoted?.conversation ||
            quoted?.extendedTextMessage?.text ||
            quoted?.imageMessage?.caption ||
            quoted?.documentMessage?.caption ||
            quoted?.videoMessage?.caption ||
            '';
          if (
            group &&
            !info?.mentionedJid?.some((id) => selfIds.includes(sdk.jidNormalizedUser(id))) &&
            !quotedText.startsWith(marker.trim())
          )
            return;
          await context.receive({
            id: `${jid}:${message.key.id}`,
            peerId: jid,
            senderId,
            group,
            text,
            label: message.pushName || peerLabel('WhatsApp', senderId),
            route: { jid },
            attachments: media
              ? [
                  {
                    name:
                      media.fileName ||
                      (body.imageMessage
                        ? 'image.jpg'
                        : body.audioMessage
                          ? 'audio.ogg'
                          : body.videoMessage
                            ? 'video.mp4'
                            : body.stickerMessage
                              ? 'sticker.webp'
                              : 'attachment'),
                    mimeType: media.mimetype,
                    size: Number(media.fileLength) || undefined,
                    load: async ({ signal }) => ({
                      stream: await sdk.downloadMediaMessage(
                        message,
                        'stream',
                        { options: { signal } },
                        {
                          logger: context.logger,
                          reuploadRequest: (item) => session.socket.updateMediaMessage(item),
                        },
                      ),
                    }),
                  },
                ]
              : [],
          });
        },
      });
      const identity = await timeout(session.ready, context.signal, 180000);
      account = sdk.jidNormalizedUser(identity.accountJid);
      context.status('connected', { account: identity.name || peerLabel('WhatsApp', account) });
    },
    async sendText(route, text) {
      for (const part of chunks(text, 3500))
        await session.socket.sendMessage(route.jid, { text: marker + part });
    },
    sendFile: (route, file) =>
      session.socket.sendMessage(
        route.jid,
        file.kind === 'image'
          ? { image: file.bytes, mimetype: file.mimeType, caption: marker.trim() }
          : {
              document: file.bytes,
              mimetype: file.mimeType,
              fileName: file.fileName,
              caption: marker.trim(),
            },
      ),
    async stop() {
      await session?.close();
    },
  };
}
