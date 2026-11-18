import fs from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import sharp from 'sharp';

const root = path.resolve(import.meta.dirname, '../..');
const exe = process.env.KAKA_SITE_APP_EXE;
const output = path.join(root, 'site/assets');
const qa = path.join(root, 'artifacts/qa/website/app-captures');
await fs.mkdir(output, { recursive: true });
await fs.mkdir(qa, { recursive: true });
const provenance = [];
for (const language of ['en', 'zh-CN']) {
  const zh = language === 'zh-CN';
  const dir = path.join(root, '.kaka', `website-capture-${language}-${process.pid}`);
  await fs.mkdir(dir, { recursive: true });
  const prompt = zh
    ? '按片区把清单里的地点归类，并列出适合的活动：前海石公园、莲花山公园、深圳博物馆。资料不全的地方标出来。'
    : 'Group these places by area and list the activities: Qianhai Stone Park, Lianhuashan Park, and Shenzhen Museum. Mark any details that need checking.';
  const result = zh
    ? '以下内容使用演示资料，未查询手机 App。\n\n### 整理结果\n- **南山**：前海石公园，海边散步。\n- **福田**：莲花山公园，公园散步；深圳博物馆，室内参观。\n\n### 待核对\n开放时间、预约要求和费用。'
    : 'This uses demonstration data. No phone app was queried.\n\n### Organized notes\n- **Nanshan:** Qianhai Stone Park, for a seaside walk.\n- **Futian:** Lianhuashan Park, for a park walk; Shenzhen Museum, for an indoor visit.\n\n### Still to check\nOpening hours, booking requirements, and admission fees.';
  const now = new Date().toISOString();
  await fs.writeFile(
    path.join(dir, 'state.json'),
    JSON.stringify({
      settings: {
        language,
        theme: 'light',
        autoStart: false,
        closeBehavior: 'quit',
        closeChosen: true,
        notifications: false,
        adbPath: path.join(dir, 'no-phone-access.exe'),
      },
      onboardingDone: true,
      selectedModel: 'example',
      models: [
        {
          id: 'example',
          name: zh ? '示例模型' : 'Example model',
          model: 'your-model',
          baseUrl: 'https://model.example/v1',
          api: 'openai-completions',
          vision: true,
          tools: true,
        },
      ],
      sessions: [{ id: 'website-demo', deviceIds: [] }],
      tasks: [
        {
          id: 'website-task',
          sessionId: 'website-demo',
          title: zh ? '整理出游信息（演示）' : 'Organize trip notes (demo)',
          prompt,
          result,
          source: 'desktop',
          status: 'completed',
          createdAt: now,
          endedAt: now,
          devices: { deviceIds: [] },
          steps: [],
          updates: [],
          screenshots: [],
          attachments: [],
          archived: false,
        },
      ],
      wechat: { autoConnect: false, enabled: false },
    }),
  );
  const env = { ...process.env, KAKA_DATA_DIR: dir };
  if (exe) delete env.KAKA_NODE;
  else env.KAKA_NODE = process.execPath;
  const app = await electron.launch({
    ...(exe ? { executablePath: exe, args: [] } : { args: ['.'] }),
    cwd: root,
    env,
    timeout: 40000,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.shell');
    await app.evaluate(({ BrowserWindow, dialog }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1180, 800);
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
    await page.locator('[data-action="nav:history"]').first().click();
    await page.locator('.history-row [data-action="open"]').first().click();
    await page.waitForSelector('.messages');
    await page.evaluate(() => document.fonts.ready);
    const raw = path.join(qa, `${language}-conversation.png`);
    await page.screenshot({ path: raw });
    const target = path.join(output, `app-${language === 'en' ? 'en' : 'zh'}.webp`);
    await sharp(raw)
      .resize({ width: 1416, withoutEnlargement: true })
      .webp({ quality: 88, effort: 6 })
      .toFile(target);
    provenance.push({
      file: path.relative(root, target).replaceAll('\\', '/'),
      origin:
        'Native OPENBAKA Windows interface, captured from an isolated fixture with synthetic task data. No live provider request or phone operation.',
      language,
      productVersion: '0.4.1',
    });
    await page.locator('[data-action="nav:settings"]').first().click();
    await page.locator('[data-action="settings:data"]').first().click();
    await page.locator('[data-action="privacyReview"]').first().click();
    await page.waitForSelector('.privacy-services');
    const privacy = path.join(qa, `${language}-sharing.png`);
    await page.screenshot({ path: privacy });
    const sharingTarget = path.join(output, `sharing-${zh ? 'zh' : 'en'}.webp`);
    await sharp(privacy)
      .resize({ width: 1180, withoutEnlargement: true })
      .webp({ quality: 88, effort: 6 })
      .toFile(sharingTarget);
    provenance.push({
      file: path.relative(root, sharingTarget).replaceAll('\\', '/'),
      origin:
        'Native OPENBAKA data-sharing dialog with a reserved example model endpoint; no real credentials or user data.',
      language,
      productVersion: '0.4.1',
    });
  } finally {
    await app.close();
  }
}
await fs.writeFile(path.join(output, 'provenance.json'), JSON.stringify(provenance, null, 2) + '\n');
console.log(`Captured ${provenance.length} website product images using demonstration data.`);
