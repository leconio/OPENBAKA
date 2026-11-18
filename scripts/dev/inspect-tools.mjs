import path from 'node:path';
import fs from 'node:fs/promises';
import { MobileClient } from '../../packages/host/src/mobile.mjs';
const mobile = new MobileClient({
  dataDir: path.resolve('.kaka/tools'),
  adbPath: () => 'C:/Android/Sdk/platform-tools/adb.exe',
  log: () => {},
});
try {
  const tools = await mobile.start();
  await fs.writeFile('.kaka/mobile-tools.json', JSON.stringify(tools, null, 2));
  for (const t of tools) console.log(t.name, JSON.stringify(t.inputSchema));
} finally {
  await mobile.close();
}
