import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isIP } from 'node:net';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const ready = JSON.parse(await fs.readFile(process.env.KAKA_P2P_READY, 'utf8'));
const hostIPs = (process.env.KAKA_P2P_CLIENT_HOST_IPS || ready.ip).split(',');
assert.ok(hostIPs.length > 0 && hostIPs.every((ip) => isIP(ip) === 4));
const base = process.env.KAKA_P2P_OWNER || 'http://' + ready.listen;
const out = path.resolve(process.env.KAKA_P2P_CLIENT_OUT || 'artifacts/qa/p2p-review-20261108/live-browser');
await fs.mkdir(out, { recursive: true });
const receipt = {
  passed: false,
  startedAt: new Date().toISOString(),
  buildId: ready.version.buildId,
  hostIP: ready.ip,
  verifiedHostIPs: hostIPs,
  cases: [],
  boundary:
    'Real MuMu Android, Go owner service and Google Chrome. The broker URL comes from the explicitly selected Host configuration; credentials are not recorded here. Signaling/owner HTTP is separate from direct media. The recorded host IP identifies loopback versus cross-machine evidence; no relay is accepted.',
};
const api = async (endpoint, body) => {
  const response = await fetch(base + endpoint, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Host: ready.listen, 'X-Kaka-Admin': ready.adminToken, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(endpoint === '/api/share' ? 60000 : 20000),
  });
  const value = await response.json();
  if (!response.ok) throw Error(`Native API ${response.status}: ${value.error || 'request failed'}`);
  return value;
};
async function until(label, read, predicate, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(150);
  }
  throw Error(`Timed out: ${label}`);
}
const adb = (serial, ...args) =>
  execFileSync(
    process.env.KAKA_P2P_CLIENT_ADB || 'C:/Android/Sdk/platform-tools/adb.exe',
    ['-P', '5038', '-s', serial, ...args],
    { windowsHide: true, encoding: 'utf8', timeout: 15000 },
  );
const activity = (serial) =>
  adb(serial, 'shell', 'dumpsys', 'activity', 'activities').match(
    /(?:mResumedActivity|topResumedActivity|ResumedActivity):.*?\s([\w.]+\/[\w.$]+)\s/,
  )?.[1] || '';
const trigger = async (file) => {
  if (process.env.KAKA_P2P_REMOTE)
    execFileSync('ssh', [process.env.KAKA_P2P_REMOTE, '/usr/bin/touch', file], {
      windowsHide: true,
      timeout: 10000,
    });
  else await fs.writeFile(file, 'stop\n');
};
const browser = await chromium.launch({
  executablePath:
    process.env.KAKA_CHROME ||
    (process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
      : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  headless: true,
});
let context;
async function newViewer(protocol, corePort) {
  context = await browser.newContext({
    viewport: { width: 1100, height: 850 },
    ignoreHTTPSErrors: new URL(ready.broker).hostname === '127.0.0.1',
  });
  await context.addInitScript(
    ({ protocol, hostIP, corePort }) => {
      const allow = (candidate, incoming) => {
        const raw = typeof candidate === 'string' ? candidate : candidate?.candidate;
        if (!raw) return true;
        const fields = raw.trim().replace(/^a=/, '').split(/\s+/);
        if (fields[2]?.toLowerCase() !== protocol) return false;
        return protocol !== 'tcp' || !incoming || (fields[4] === hostIP && Number(fields[5]) !== corePort);
      };
      const filterSDP = (sdp, incoming) =>
        sdp
          .split('\r\n')
          .filter((line) => !line.startsWith('a=candidate:') || allow(line, incoming))
          .join('\r\n');
      const Peer = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Peer {
        setRemoteDescription(value) {
          return super.setRemoteDescription({ type: value.type, sdp: filterSDP(value.sdp, true) });
        }
        addIceCandidate(value) {
          return allow(value, true) ? super.addIceCandidate(value) : Promise.resolve();
        }
      };
      const Socket = window.WebSocket;
      window.WebSocket = class extends Socket {
        send(data) {
          const message = JSON.parse(data);
          if (message.type === 'ice' && !allow(message.candidate, false)) return;
          if (message.type === 'offer' && message.sdp) message.sdp = filterSDP(message.sdp, false);
          return super.send(JSON.stringify(message));
        }
      };
    },
    { protocol, hostIP: ready.ip, corePort },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  return page;
}
async function playable(page, protocol, expectedMappedPort) {
  const result = await until(
    'real decoded video',
    () =>
      page.evaluate(async () => {
        const pc = window.__p2p?.pc,
          dc = window.__p2p?.dc;
        const screen = document.querySelector('#screen');
        if (
          pc?.connectionState !== 'connected' ||
          dc?.readyState !== 'open' ||
          screen.paused ||
          screen.readyState < 2 ||
          !screen.videoWidth ||
          !document.querySelector('#video-placeholder').hidden
        )
          return null;
        const stats = await pc.getStats();
        let pair, video;
        stats.forEach((entry) => {
          if (entry.type === 'transport') pair = stats.get(entry.selectedCandidatePairId);
          if (entry.type === 'inbound-rtp' && entry.kind === 'video') video = entry;
        });
        const local = stats.get(pair?.localCandidateId),
          remote = stats.get(pair?.remoteCandidateId);
        return {
          protocol: local?.protocol,
          localType: local?.candidateType,
          remoteType: remote?.candidateType,
          remoteAddress: remote?.address || remote?.ip,
          remotePort: remote?.port,
          framesDecoded: video?.framesDecoded,
          bytesReceived: video?.bytesReceived,
          width: document.querySelector('#screen').videoWidth,
          height: document.querySelector('#screen').videoHeight,
        };
      }),
    (value) => (value?.framesDecoded || 0) > 0,
  );
  assert.equal(result.protocol, protocol);
  assert.notEqual(result.localType, 'relay');
  assert.notEqual(result.remoteType, 'relay');
  assert.ok(
    hostIPs.includes(result.remoteAddress),
    'media must connect directly to the other machine, outside the signaling tunnel',
  );
  if (protocol === 'tcp') {
    const state = await api('/api/state');
    const mapped = state.share.mappings.find(
      (entry) => entry.source === 'natmap-tcp' && entry.state === 'mapped',
    );
    assert.equal(
      result.remotePort,
      expectedMappedPort ?? mapped?.publicPort,
      'core ICE-TCP must not satisfy the mapped-port test',
    );
  }
  return result;
}
async function runCase(name, serial, protocol, mode) {
  const item = { name, protocol, checks: [] };
  receipt.cases.push(item);
  adb(serial, 'shell', 'am', 'start', '-a', 'android.settings.SETTINGS');
  await api('/api/share', {
    serial,
    deviceName: name,
    minutes: mode === 'expiry' ? 1 : 3,
    control: mode !== 'expiry',
    viewerUnlock: false,
  });
  const state = await until(
    'TCP mapping discovery',
    () => api('/api/state'),
    (value) =>
      value.share?.mappings.some((entry) => entry.source === 'natmap-tcp' && entry.state === 'mapped'),
  );
  const share = state.share;
  const mapping = share.mappings.find((entry) => entry.source === 'natmap-tcp');
  const page = await newViewer(protocol, mapping.localPort);
  await page.goto(share.url, { waitUntil: 'domcontentloaded' });
  item.media = await playable(page, protocol);
  item.checks.push('real Android H.264 decoded through selected direct transport');
  await page.screenshot({ path: path.join(out, `${name}-view.png`), fullPage: true });
  const before = (await api('/api/state')).share.controls;
  await page.evaluate(() =>
    window.__p2p.dc.send(JSON.stringify({ type: 'key', key: 'home', lease: 'invalid-test-lease' })),
  );
  await delay(350);
  assert.equal((await api('/api/state')).share.controls, before);
  item.checks.push('default view rejects raw unauthorized control payload');
  if (mode === 'expiry') {
    assert.ok(!(await page.locator('#take-control').isVisible()));
    await page.waitForFunction(
      () =>
        document.querySelector('#viewer').hidden &&
        /结束|过期/.test(document.querySelector('#title').textContent),
      undefined,
      { timeout: Math.max(0, share.expiresAt - Date.now()) + 15000 },
    );
    await until(
      'expired native share fully cleaned up',
      () => api('/api/state'),
      (value) => !value.share,
      15000,
    );
    item.checks.push('actual one-minute deadline closes native share and viewer');
  } else {
    await page.locator('#take-control').click();
    const request = await until(
      'takeover request',
      () => api('/api/control'),
      (value) => value.request?.kind === 'takeover',
    );
    await api('/api/control', { id: request.request.id, grant: true });
    await page.locator('[data-key="home"]').waitFor({ state: 'visible' });
    if (process.env.KAKA_P2P_INPUT_CHECK === '1') {
      // These two MuMu fixtures use Android Settings' top search box.
      const video = await page.locator('#screen').boundingBox();
      await page.locator('#screen').click({ position: { x: video.width / 2, y: video.height * 0.075 } });
      const dumpFile = '/data/local/tmp/kaka-p2p-review-input.xml';
      const hierarchy = () => {
        try {
          try {
            adb(serial, 'shell', 'uiautomator', 'dump', '--compressed', dumpFile);
          } catch (error) {
            // MuMu may exit 139 after writing a complete hierarchy. Require
            // that exact completion marker and validate the actual XML below.
            if (error.status !== 139 || !error.stdout?.includes('dumped to: ' + dumpFile)) throw error;
          }
          const xml = adb(serial, 'shell', 'cat', dumpFile);
          assert.ok(xml.includes('<hierarchy') && xml.includes('</hierarchy>'));
          return xml;
        } finally {
          adb(serial, 'shell', 'rm', '-f', dumpFile);
        }
      };
      await until(
        'real screen touch focuses Android search',
        hierarchy,
        (xml) =>
          /<node[^>]*class="android.widget.(?:EditText|AutoCompleteTextView)"[^>]*focused="true"/.test(xml),
        15000,
      );
      await page.locator('#text-toggle').click();
      await page.locator('#phone-text').fill('p2p中文验收');
      await page.locator('#text-form button[type="submit"]').click();
      await until(
        'Unicode input actually reaches Android',
        hierarchy,
        (xml) => xml.includes('text="p2p中文验收"'),
        15000,
      );
      item.checks.push(
        'real H5 touch focuses Android input and Unicode clipboard paste reaches its EditText',
      );
      await page.screenshot({ path: path.join(out, `${name}-unicode-input.png`), fullPage: true });
    }
    await page.locator('[data-key="home"]').click();
    await until(
      'native home control',
      () => api('/api/state'),
      (value) => value.share.controls > before,
    );
    await until(
      'Android actually navigated home',
      async () => activity(serial),
      (value) => value && !value.startsWith('com.android.settings/'),
    );
    item.checks.push('owner grant enables DataChannel control and Android actually changes activity');
    await page.locator('#continue-agent').click();
    const continued = await until(
      'continue request',
      () => api('/api/control'),
      (value) => value.request?.kind === 'continue',
    );
    assert.equal(continued.mode, 'view');
    await api('/api/control', { grant: false });
    item.checks.push('completion revokes input before host resumes');
    if (protocol === 'tcp') {
      const beforeMapping = (await api('/api/state')).share.mappings.find(
        (entry) => entry.source === 'natmap-tcp' && entry.state === 'mapped',
      );
      assert.ok(beforeMapping?.bindPort);
      await page.evaluate(() => {
        window.__oldPeer = window.__p2p.pc;
      });
      await trigger(ready.cutFile);
      const rebuilt = await until(
        'HTTP anchor rebuild produces a new mapped listener',
        () => api('/api/state'),
        (value) =>
          value.share?.mappings.some(
            (entry) =>
              entry.source === 'natmap-tcp' &&
              entry.state === 'mapped' &&
              entry.updatedAt !== beforeMapping.updatedAt &&
              (ready.fixture.tcpBindPort !== 0 || entry.bindPort !== beforeMapping.bindPort),
          ),
      );
      item.rebuiltMapping = rebuilt.share.mappings.find(
        (entry) => entry.source === 'natmap-tcp' && entry.state === 'mapped',
      );
      // Accepted streams survive anchor replacement. A healthy peer keeps its
      // connection; only a failed peer should renegotiate after mapping progress.
      await page.waitForFunction(() => window.__p2p?.pc?.connectionState === 'connected', undefined, {
        timeout: 45000,
      });
      const retained = await page.evaluate(() => window.__p2p.pc === window.__oldPeer);
      item.recoveredMedia = await playable(page, protocol, retained ? beforeMapping.publicPort : undefined);
      item.checks.push('HTTP anchor interruption rebuilds mapping while real TCP video remains usable');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await playable(page, protocol);
      item.checks.push('saved guest ticket restores video after a real page reload');
    }
    if (mode === 'parent-exit') {
      await trigger(ready.stopFile);
      await page.waitForFunction(
        () =>
          document.querySelector('#viewer').hidden &&
          /结束|过期/.test(document.querySelector('#title').textContent),
        undefined,
        { timeout: 20000 },
      );
      item.checks.push('closing parent stdin ends active native video session');
    } else {
      await api('/api/end', {});
      await page.waitForFunction(() => document.querySelector('#viewer').hidden, undefined, {
        timeout: 15000,
      });
      await until(
        'ended native share fully cleaned up',
        () => api('/api/state'),
        (value) => !value.share,
        15000,
      );
      item.checks.push('explicit end closes session and viewer');
    }
  }
  await until(
    'closed room rejects previous access code',
    async () => {
      const response = await context.request.post(share.url.replace('/s/', '/api/rooms/') + '/join', {
        data: { password: share.password },
      });
      return response.status();
    },
    (status) => status === 410,
    15000,
  );
  item.checks.push('closed room refuses rejoining with the previous access code');
  await context.close();
  context = null;
  console.log(JSON.stringify({ case: name, passed: true, checks: item.checks.length, protocol }));
}
try {
  await runCase('MuMu-A-native-TCP', ready.devices[0], 'tcp', 'control');
  if (ready.devices[1]) await runCase('MuMu-B-native-TCP', ready.devices[1], 'tcp', 'control');
  if (process.env.KAKA_P2P_INPUT_CHECK !== '1') {
    await runCase('MuMu-A-readonly-expiry', ready.devices[0], 'tcp', 'expiry');
    await runCase(
      ready.devices[1] ? 'MuMu-B-parent-exit' : 'MuMu-A-parent-exit',
      ready.devices.at(-1),
      'tcp',
      'parent-exit',
    );
  }
  receipt.passed = true;
} catch (error) {
  receipt.failure = error.message;
  if (context) {
    const page = context.pages()[0];
    if (page) await page.screenshot({ path: path.join(out, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  await api('/api/end', {}).catch(() => {});
  await browser.close();
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
}
