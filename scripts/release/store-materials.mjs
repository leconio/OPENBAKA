import fs from 'node:fs/promises';
import path from 'node:path';
import { projectRoot, readBuildManifest } from '../lib/layout.mjs';
import { storeProfile } from '../lib/windows-store.mjs';
import { privacyText } from '../../packages/shared/src/privacy-policy.mjs';

const profile = await storeProfile();
const listing = JSON.parse(
  await fs.readFile(path.join(projectRoot, 'config/windows-store-listing.json'), 'utf8'),
);
const build = await readBuildManifest();
const output = path.resolve(
  process.env.KAKA_STORE_MATERIALS || path.join(projectRoot, 'artifacts/qa/windows-store/submission'),
);
await fs.mkdir(output, { recursive: true });
await fs.copyFile(path.join(projectRoot, 'dist/docs/privacy.html'), path.join(output, 'privacy.html'));
await fs.writeFile(path.join(output, 'privacy.txt'), privacyText(profile));
await fs.writeFile(
  path.join(output, 'listing.json'),
  JSON.stringify(
    {
      ...listing,
      supportEmail: profile.supportEmail,
      websiteUrl: profile.websiteUrl,
      privacyPolicyUrl: profile.privacyPolicyUrl,
      privacyPolicyMode: profile.privacyPolicyMode,
      sourceSnapshotId: build.sourceSnapshotId,
      productDraft: `https://partner.microsoft.com/zh-CN/dashboard/products/${profile.storeId}/overview`,
      published: false,
    },
    null,
    2,
  ) + '\n',
);
console.log(`Prepared local Store listing and bilingual privacy policy: ${output}`);
