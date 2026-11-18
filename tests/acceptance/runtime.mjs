import path from 'node:path';
import { AppHost } from '../../packages/host/src/app-host.mjs';
const host = new AppHost({
  root: process.cwd(),
  dataDir: path.resolve('.kaka/runtime-smoke'),
  vault: {
    seal: async () => {
      throw Error('Smoke run does not persist credentials');
    },
    open: async () => {
      throw Error('No credentials in smoke run');
    },
  },
});
host.on('state', () => {});
try {
  await host.initialize();
  console.log('INITIALIZED');
  await host.startServices();
  console.log(
    'TOOLS',
    host.mobile.tools.map((t) => t.name),
  );
  const result = await host.runtime.harness.run(
    '这是连接检查，不需要操作手机或调用任何工具。请只回复：连接正常。',
    { sessionId: crypto.randomUUID() },
  );
  console.log('DSH_RESULT', result.finalResponse);
} catch (error) {
  console.error('SMOKE_FAILED', error.stack);
  console.error('LOGS', host.logs);
  process.exitCode = 1;
} finally {
  await host.close().catch((error) => {
    console.error('CLOSE', error.message);
    process.exitCode = 1;
  });
}
