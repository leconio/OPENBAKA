import fs from 'node:fs';
import path from 'node:path';

export function readDistribution(root) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(path.join(root, 'distribution.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { edition: 'direct' };
    throw error;
  }
  if (!['direct', 'microsoft-store'].includes(value?.edition)) throw Error('Invalid distribution metadata');
  if (value.edition === 'microsoft-store') {
    if (
      !/^[A-Z0-9]{12}$/.test(value.storeId) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.supportEmail) ||
      typeof value.privacyRevision !== 'string' ||
      !Array.isArray(value.disabledChannels) ||
      !value.disabledChannels.includes('whatsapp')
    )
      throw Error('Incomplete Store distribution metadata');
  }
  return value;
}
