import { spawn } from 'node:child_process';
import fs from 'node:fs';
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const language = process.argv[2] || 'zh-CN';
if (!['zh-CN', 'en'].includes(language)) throw new Error('Expected zh-CN or en');
const child = spawn(process.execPath, ['tests/acceptance/ui/desktop.mjs'], {
  stdio: 'inherit',
  windowsHide: true,
  env: {
    ...process.env,
    KAKA_TEST_LANG: language,
    KAKA_TEST_GESTURES: process.env.KAKA_TEST_GESTURES || '1',
    KAKA_TEST_SKILLS: process.env.KAKA_TEST_SKILLS || '1',
    KAKA_TEST_MODELS: process.env.KAKA_TEST_MODELS || '1',
    KAKA_TEST_BRAND: process.env.KAKA_TEST_BRAND || '1',
    KAKA_TEST_CHROME: process.env.KAKA_TEST_CHROME || '1',
    KAKA_TEST_DEVICE_DETAILS: process.env.KAKA_TEST_DEVICE_DETAILS || '1',
    KAKA_UI_DATA: process.env.KAKA_UI_DATA || `.kaka/ui-v${version}-${language}`,
    KAKA_UI_OUT:
      process.env.KAKA_UI_OUT ||
      `${process.env.KAKA_RELEASE_EVIDENCE || `artifacts/qa/${version}`}/${language}`,
  },
});
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code || 0;
});
