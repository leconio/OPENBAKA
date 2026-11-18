import fs from 'node:fs/promises';
import path from 'node:path';
import { buildRoot } from '../lib/layout.mjs';
import { storeProfile } from '../lib/windows-store.mjs';
import { privacyHtml } from '../../packages/shared/src/privacy-policy.mjs';

export async function buildDistribution() {
  const edition = process.env.KAKA_EDITION || 'direct';
  if (!['direct', 'microsoft-store'].includes(edition)) throw Error('Unknown KAKA_EDITION');
  const profile = await storeProfile();
  const value = {
    edition,
    supportEmail: profile.supportEmail,
    publisherDisplayName: profile.publisherDisplayName,
    privacyRevision: profile.privacyRevision,
    privacyPolicyUrl: profile.privacyPolicyUrl,
    privacyPolicyMode: profile.privacyPolicyMode,
    ...(edition === 'microsoft-store'
      ? {
          storeId: profile.storeId,
          packageFamilyName: profile.packageFamilyName,
          disabledChannels: profile.disabledChannels,
        }
      : { disabledChannels: [] }),
  };
  await fs.mkdir(path.join(buildRoot, 'docs'), { recursive: true });
  await fs.writeFile(path.join(buildRoot, 'distribution.json'), JSON.stringify(value, null, 2) + '\n');
  await fs.writeFile(path.join(buildRoot, 'docs/privacy.html'), privacyHtml(value));
  if (edition === 'microsoft-store')
    await fs.writeFile(
      path.join(buildRoot, 'packages/host/src/channels/transport-whatsapp.mjs'),
      "export function createWhatsappTransport() { throw Error('WhatsApp is unavailable in the Microsoft Store edition'); }\n",
    );
}
