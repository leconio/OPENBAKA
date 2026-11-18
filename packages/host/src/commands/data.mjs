import fs from 'node:fs/promises';
import path from 'node:path';
import { t as tr } from '../../../i18n/src/index.mjs';
import { now } from '../storage.mjs';
import { clearLaunchLogs } from '../launch-log.mjs';
import { packageDirectory } from '../dependencies.mjs';

export const methods = [
  'diagnostics',
  'data.usage',
  'data.cleanLogs',
  'data.archivePreview',
  'data.licenses',
  'data.cleanArchived',
];

export async function handle(host, method, args) {
  switch (method) {
    case 'diagnostics':
      return host.diagnostics();
    case 'data.usage':
      return host.usage();
    case 'data.cleanLogs': {
      host.logs = [];
      await host.logWrites;
      await clearLaunchLogs(host.dataDir);
      const dir = path.join(host.dataDir, 'logs');
      const current = `diagnostic-${now().slice(0, 10)}.jsonl`;
      for (const name of await fs.readdir(dir).catch(() => [])) {
        if (name === current || (name.startsWith('scrcpy') && host.device.controls.size)) continue;
        if (!/^(diagnostic-.*\.jsonl|scrcpy.*\.log)$/.test(name)) continue;
        await fs.unlink(path.join(dir, name));
      }
      host.changed();
      return true;
    }
    case 'data.archivePreview': {
      const { removed, ids } = host.archiveCleanupPlan();
      const files = await host.attachments.filesForCleanup(ids);
      return {
        tasks: removed.length,
        screenshots: removed.reduce((count, task) => count + task.screenshots.length, 0),
        files: files.length,
        bytes: files.reduce((total, file) => total + file.bytes, 0),
      };
    }
    case 'data.licenses': {
      const parts = [];
      for (const pkg of [
        '@deepseek-ai/dsh',
        '@mobilenext/mobile-mcp',
        '@xmanrui/dsh-im',
        '@modelcontextprotocol/sdk',
        'electron',
        'qrcode',
        'yaml',
        'yazl',
      ]) {
        let dir;
        try {
          dir = packageDirectory(pkg);
        } catch {}
        const meta = JSON.parse(
          dir ? await fs.readFile(path.join(dir, 'package.json'), 'utf8').catch(() => '{}') : '{}',
        );
        const names = dir ? await fs.readdir(dir).catch(() => []) : [];
        const name = names.find((n) => /^licen[sc]e(?:\.|$)/i.test(n));
        parts.push(`${pkg} ${meta.version || ''} · ${meta.license || ''}
${name ? await fs.readFile(path.join(dir, name), 'utf8') : tr('host.licenseDistributedComponent')}`);
      }
      return parts.join('\n\n----------------\n\n');
    }
    case 'data.cleanArchived':
      host.archiveCleanup ||= host.cleanArchived().finally(() => (host.archiveCleanup = null));
      return host.archiveCleanup;
  }
}
