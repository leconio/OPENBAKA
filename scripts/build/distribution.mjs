import fs from 'node:fs/promises';
import path from 'node:path';
import { buildRoot } from '../lib/layout.mjs';
import { storeProfile } from '../lib/windows-store.mjs';
import redistribution from '../../config/redistribution-policy.cjs';
import { privacyHtml } from '../../packages/shared/src/privacy-policy.mjs';
import { releaseInfo } from '../../packages/shared/src/release-info.mjs';
import { officialUrl } from '../../packages/shared/src/site.mjs';

export async function buildDistribution({ packaged = false } = {}) {
  const edition = process.env.KAKA_EDITION || 'direct';
  if (!['direct', 'microsoft-store'].includes(edition)) throw Error('Unknown KAKA_EDITION');
  const store = edition === 'microsoft-store';
  const profile = store
    ? await storeProfile()
    : {
        supportEmail: releaseInfo.supportEmail,
        supportUrl: officialUrl('/support/'),
        publisherDisplayName: releaseInfo.publisher,
        privacyRevision: releaseInfo.privacyRevision,
        privacyPolicyUrl: releaseInfo.origin ? officialUrl('/privacy/') : null,
        privacyPolicyMode: 'embedded',
      };
  const value = {
    edition,
    supportEmail: profile.supportEmail,
    supportUrl: profile.supportUrl,
    publisherDisplayName: profile.publisherDisplayName,
    privacyRevision: profile.privacyRevision,
    privacyPolicyUrl: profile.privacyPolicyUrl,
    privacyPolicyMode: profile.privacyPolicyMode,
    disabledChannels: [
      ...new Set([
        ...(store ? profile.disabledChannels : []),
        ...(packaged || store ? redistribution.disabledChannels : []),
      ]),
    ],
    disabledQrLogins: packaged || store ? redistribution.disabledQrLogins : [],
    ...(store
      ? {
          storeId: profile.storeId,
          packageFamilyName: profile.packageFamilyName,
        }
      : {}),
  };
  await fs.mkdir(path.join(buildRoot, 'docs'), { recursive: true });
  await fs.writeFile(path.join(buildRoot, 'distribution.json'), JSON.stringify(value, null, 2) + '\n');
  await fs.writeFile(path.join(buildRoot, 'docs/privacy.html'), privacyHtml(value));
  if (store)
    await fs.writeFile(
      path.join(buildRoot, 'packages/host/src/channels/transport-whatsapp.mjs'),
      "export function createWhatsappTransport() { throw Error('WhatsApp is unavailable in the Microsoft Store edition'); }\n",
    );
}
