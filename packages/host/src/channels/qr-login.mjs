import QRCode from 'qrcode';
import { setTimeout as delay } from 'node:timers/promises';
import { upstream } from './transport-utils.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';

export async function beginQrLogin(id, { signal, qr }) {
  if (id === 'qq') {
    const { QqQrAuth } = await upstream('qq/qr-auth.mjs');
    return new Promise((resolve, reject) => {
      new QqQrAuth({ source: 'kakabaka' }).start(
        {
          onSuccess: (items) => {
            if (!signal.aborted) resolve({ appId: items[0]?.appId, appSecret: items[0]?.appSecret });
          },
          onFailure: reject,
          onQrDisplayed: (url) => {
            QRCode.toDataURL(url, { width: 280, margin: 2 })
              .then((image) => {
                if (!signal.aborted) qr(image);
              })
              .catch(reject);
          },
        },
        { signal },
      );
      signal.addEventListener(
        'abort',
        () => reject(signal.reason || new Error(tr('common.connectionCanceled'))),
        {
          once: true,
        },
      );
    });
  }
  const { WecomQrAuth } = await upstream('wecom/qr-auth.mjs');
  const api = new WecomQrAuth({ source: 'kakabaka' });
  const attempt = await api.start({ signal });
  signal.throwIfAborted();
  qr(await QRCode.toDataURL(attempt.verificationUrl, { width: 280, margin: 2 }));
  while (!signal.aborted && Date.now() < attempt.expiresAt) {
    const result = await api.poll({ scode: attempt.scode, signal });
    if (result.status === 'success') return { botId: result.remoteBotId, secret: result.secret };
    if (['expired', 'failed'].includes(result.status)) break;
    await delay(attempt.pollIntervalMs || 1500, undefined, { signal });
  }
  throw new Error(tr('host.channels.qrCodeExpired'));
}
