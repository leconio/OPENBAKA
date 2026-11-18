import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { AttachmentStore } from '../../packages/host/src/attachments.mjs';
import { MediaService, mediaMime, publicMediaPath } from '../../packages/host/src/media.mjs';
import { PrimaryMediaReader, mediaRequest } from '../../packages/host/src/media-model.mjs';
import { ModelProfiles } from '../../packages/host/src/model-profiles.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=',
  'base64',
);
const wav = Buffer.concat([Buffer.from('RIFF0000WAVEfmt '), Buffer.alloc(32)]);
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(24)]);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const vault = {
  open: async (value) => (value === 'encrypted-test-key' ? 'private-fixture-key' : 'private-fixture-header'),
};
const profile = (url, extra = {}) => ({
  id: 'primary',
  name: 'Primary',
  api: 'openai-completions',
  model: 'exact-primary-id',
  baseUrl: url,
  vision: true,
  mediaInput: 'openai-audio',
  encryptedKey: 'encrypted-test-key',
  headers: [{ id: 'header', name: 'X-Tenant', encryptedValue: 'encrypted-header' }],
  ...extra,
});
const original = (bytes = wav, kind = 'audio', mimeType = 'audio/wav') => ({
  id: 'original',
  name: 'original.wav',
  bytes,
  kind,
  mimeType,
  sha256: digest(bytes),
});
async function localService(t, callback) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = { url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) };
    calls.push(call);
    await callback(call, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${server.address().port}`, calls };
}
const reply = (res, body, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
async function files(t) {
  const root = path.resolve('.kaka/media-tests');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'run-'));
  t.after(async () => {
    assert.ok(dir.startsWith(root + path.sep));
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, store: new AttachmentStore(dir) };
}

test('primary audio receives every original byte, frozen model/auth, context and no transcription endpoint', async (t) => {
  const server = await localService(t, (call, res) =>
    reply(res, { choices: [{ message: { content: 'Room 1802, not 1803' }, finish_reason: 'stop' }] }),
  );
  const reader = new PrimaryMediaReader(vault),
    task = { id: 'task', model: profile(server.url + '/gateway/v1') };
  const file = original();
  const result = await reader.read(task, file, 'Read the address and negation');
  assert.equal(server.calls[0].url, '/gateway/v1/chat/completions');
  assert.equal(server.calls[0].body.model, task.model.model);
  assert.equal(server.calls[0].headers.authorization, 'Bearer private-fixture-key');
  assert.equal(server.calls[0].headers['x-tenant'], 'private-fixture-header');
  const part = server.calls[0].body.messages[0].content[0];
  assert.deepEqual(Buffer.from(part.input_audio.data, 'base64'), file.bytes);
  assert.equal(result.originalBytesSubmitted, file.bytes.length);
  assert.equal(result.transformed, false);
  assert.equal(result.complete, true);
  assert.match(result.text, /not 1803/);
  await reader.read(task, file, 'Read the address and negation');
  assert.equal(server.calls.length, 1);
  await reader.read(task, file, 'Read the date too');
  assert.equal(server.calls.length, 2);
  await reader.read({ ...task, id: 'other-task' }, file, 'Read the date too');
  assert.equal(server.calls.length, 3);
});

test('Gemini sends the complete original video with audio intact to the same model and origin', async (t) => {
  const server = await localService(t, (call, res) =>
    reply(res, {
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: 'hidden thought' },
              { text: '00:02 says cancel; picture shows 1802' },
            ],
          },
          finishReason: 'STOP',
        },
      ],
    }),
  );
  const task = { id: 'task', model: profile(server.url + '/v1beta/openai', { mediaInput: 'gemini' }) };
  const file = { ...original(mp4, 'video', 'video/mp4'), name: 'original.mp4' };
  const result = await new PrimaryMediaReader(vault).read(task, file, 'Read picture, speech and sounds');
  assert.equal(server.calls[0].url, '/v1beta/models/exact-primary-id:generateContent');
  assert.equal(server.calls[0].headers['x-goog-api-key'], 'private-fixture-key');
  assert.equal(server.calls[0].headers.authorization, undefined);
  const part = server.calls[0].body.contents[0].parts[0];
  assert.deepEqual(Buffer.from(part.inlineData.data, 'base64'), mp4);
  assert.equal(part.inlineData.mimeType, 'video/mp4');
  assert.equal(part.videoMetadata, undefined);
  assert.equal(result.providerSampling, 'provider-controlled');
  assert.ok(!result.text.includes('hidden thought'));
});

test('unsupported media fails before any provider request and never silently switches model or format', async () => {
  const model = profile('http://127.0.0.1:1', { mediaInput: 'none' });
  assert.throws(() => mediaRequest(model, original(), 'read'), /不会自动改用/);
  assert.throws(
    () => mediaRequest({ ...model, mediaInput: 'openai-audio' }, original(mp4, 'video', 'video/mp4'), 'read'),
    /不会自动改用/,
  );
  assert.throws(
    () =>
      mediaRequest(
        { ...model, mediaInput: 'openai-audio' },
        original(Buffer.from('ogg'), 'audio', 'audio/ogg'),
        'read',
      ),
    /不会自动有损转换/,
  );
  for (const api of ['openai-responses', 'anthropic-messages'])
    assert.throws(() => mediaRequest({ ...model, api, mediaInput: 'gemini' }, original(), 'read'), /未配置/);
  const p = new ModelProfiles({ vault, read: () => [] });
  await assert.rejects(
    p.resolve({ ...model, api: 'anthropic-messages', mediaInput: 'gemini' }),
    /已确认支持/,
  );
  await assert.rejects(p.resolve({ ...model, mediaInput: 'invented-video' }), /已确认支持/);
});

test('all three image protocols preserve original bytes and request high detail without an OCR substitute', () => {
  for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
    const request = mediaRequest(
      profile('https://fixture.example/v1', { api }),
      original(png, 'image', 'image/png'),
      'Read the small print',
    );
    const body = JSON.stringify(request.body);
    assert.ok(body.includes(png.toString('base64')));
    assert.ok(body.includes('exact-primary-id'));
    assert.ok(!body.includes('ocr_model'));
  }
});

test('large original images remain unchanged; GIF and size limits never cause a resized or first-frame substitute', async (t) => {
  const { store } = await files(t),
    large = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]);
  const attachments = await store.receive([{ name: 'large.png', mimeType: 'image/png', data: large }]);
  const task = { attachments, model: { vision: true } };
  const blocks = await store.promptBlocks(task, 'Read it');
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].text, /media_read/);
  assert.deepEqual((await store.materialize(task, attachments[0].id)).bytes, large);
  assert.equal((await store.image(task, attachments[0].id)).data, large.toString('base64'));
});

test('incomplete model output is labelled and retried against the original instead of cached as complete', async (t) => {
  const server = await localService(t, (call, res) =>
    reply(res, {
      choices: [
        {
          message: { content: 'partial private-fixture-key private-fixture-header' },
          finish_reason: 'length',
        },
      ],
    }),
  );
  const reader = new PrimaryMediaReader(vault),
    task = { id: 'task', model: profile(server.url) };
  const result = await reader.read(task, original(), 'read');
  assert.equal(result.complete, false);
  assert.ok(!result.text.includes('private-fixture'));
  await reader.read(task, original(), 'read');
  assert.equal(server.calls.length, 2);
});

test('cancellation terminates a pending primary-media request without publishing or caching a result', async (t) => {
  let received;
  const started = new Promise((resolve) => {
    received = resolve;
  });
  const server = await localService(t, () => received());
  const reader = new PrimaryMediaReader(vault),
    controller = new AbortController();
  const pending = reader.read(
    { id: 'task', model: profile(server.url) },
    original(),
    'read',
    controller.signal,
  );
  await started;
  controller.abort();
  await assert.rejects(pending);
  assert.equal(reader.cache.size, 0);
});

test('provider redirects and errors never expose credentials or forward an original to another origin', async (t) => {
  const server = await localService(t, (call, res) => {
    res.setHeader('location', '/not-authorized');
    reply(res, { error: 'private-fixture-key' }, 302);
  });
  await assert.rejects(
    new PrimaryMediaReader(vault).read({ id: 'task', model: profile(server.url) }, original(), 'read'),
    (error) => /重定向/.test(error.message) && !error.message.includes('private-fixture-key'),
  );
  assert.equal(server.calls.length, 1);
});

test('media paths accept Android-readable absolute paths while traversal and shell controls remain invalid', async (t) => {
  for (const invalid of ['/sdcard/Download/../secret', '/sdcard/Download/a\nsecret', 'C:\\secret'])
    assert.throws(() => publicMediaPath(invalid));
  const { dir, store } = await files(t);
  let reads = 0;
  const media = new MediaService({
    dataDir: dir,
    attachments: store,
    vault,
    device: {
      shell: async () => '/data/data/app/secret',
      adb: async () => {
        reads++;
      },
    },
  });
  await assert.rejects(
    media.importDevice({}, { device: 'phone-A', path: '/sdcard/Download/voice.wav' }),
    /大小无效/,
  );
  assert.equal(reads, 0);
  assert.equal(publicMediaPath('/data/local/tmp/original.wav'), '/data/local/tmp/original.wav');
  assert.equal(
    publicMediaPath('/storage/emulated/10/Download/voice.wav'),
    '/storage/emulated/10/Download/voice.wav',
  );
});

test('imported original files retain source, checksum and task ownership; changed files are rejected', async (t) => {
  const { dir, store } = await files(t),
    task = {};
  let hash = digest(wav);
  const device = {
    shell: async (args) =>
      args[0] === 'realpath'
        ? '/storage/emulated/0/Download/voice.wav'
        : args[0] === 'stat'
          ? String(wav.length)
          : hash + '  voice.wav',
    adb: async () => wav,
  };
  const media = new MediaService({ dataDir: dir, attachments: store, vault, device });
  await media.importDevice(task, { device: 'phone-A', path: '/sdcard/Download/voice.wav' });
  const file = task.mediaFiles[0];
  assert.equal(file.source.device, 'phone-A');
  assert.equal(file.sha256, digest(wav));
  assert.deepEqual((await store.materialize(task, file.id)).bytes, wav);
  await assert.rejects(store.materialize({}, file.id));
  hash = 'changed';
  await assert.rejects(
    media.importDevice(task, { device: 'phone-A', path: '/sdcard/Download/voice.wav' }),
    /发生变化/,
  );
  assert.equal(task.mediaFiles.length, 1);
});

test('capture starts before playback, is bounded, uses device output and preserves screen-off on abort', async (t) => {
  const { dir, store } = await files(t),
    controller = new AbortController(),
    children = [],
    calls = [];
  let screenChecks = 0;
  const device = {
    status: async () => ({ screenOff: true, locked: false }),
    sleepDisplay: async () => {
      screenChecks++;
      return { screenOff: true };
    },
    adbPath: () => 'adb-fixture',
    scrcpyPath: () => 'scrcpy-fixture',
  };
  const media = new MediaService({
    dataDir: dir,
    attachments: store,
    vault,
    device,
    spawnCapture: (exe, args, options) => {
      calls.push({ exe, args, options });
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {
        setImmediate(() => child.emit('close', 1));
      };
      children.push(child);
      setImmediate(() => child.stdout.emit('data', Buffer.from('Recording started to wav file')));
      return child;
    },
  });
  const task = { id: 'task' };
  const result = await media.start(task, { device: 'phone-A', kind: 'audio', seconds: 3 }, controller.signal);
  assert.equal(JSON.parse(result.content[0].text).ready, true);
  assert.ok(calls[0].args.includes('--time-limit=3'));
  assert.ok(calls[0].args.includes('--audio-source=output'));
  assert.ok(calls[0].args.includes('--no-control'));
  assert.ok(calls[0].args.includes('--no-power-on'));
  assert.equal(calls[0].options.windowsHide, true);
  await assert.rejects(media.start(task, { device: 'phone-A', kind: 'video' }), /已有媒体采集/);
  const id = JSON.parse(result.content[0].text).id;
  await assert.rejects(media.stop({ id: 'other-task' }, { device: 'phone-A', id }), /不属于/);
  controller.abort();
  await media.closeTask(task);
  assert.equal(media.captures.size, 0);
  assert.ok(screenChecks > 0);
  assert.deepEqual(await fs.readdir(path.join(dir, 'media-capture')), []);
});

test('successful playback recording is task-owned and explicitly covers only its recorded interval', async (t) => {
  const { dir, store } = await files(t),
    task = { id: 'task' };
  let child;
  const device = {
    status: async () => ({ screenOff: true, locked: false }),
    sleepDisplay: async () => ({ screenOff: true }),
    adbPath: () => 'adb',
    scrcpyPath: () => 'scrcpy',
  };
  const media = new MediaService({
    dataDir: dir,
    attachments: store,
    vault,
    device,
    spawnCapture: () => {
      child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => child.emit('close', 1);
      setImmediate(() => child.stdout.emit('data', Buffer.from('Recording started')));
      return child;
    },
  });
  const result = await media.start(task, { device: 'phone-A', kind: 'audio', seconds: 2 });
  const id = JSON.parse(result.content[0].text).id,
    capture = media.captures.get(id);
  await fs.writeFile(capture.file, wav);
  child.emit('close', 0);
  const done = await media.stop(task, { device: 'phone-A', id });
  const file = JSON.parse(done.content[0].text);
  assert.equal(file.source.fullSource, false);
  assert.equal(file.source.kind, 'phone-playback-recording');
  assert.deepEqual((await store.materialize(task, file.id)).bytes, wav);
  assert.equal(media.captures.size, 0);
});

test('host requires explicit bound devices and blocks stopped tasks before any recording/import', async () => {
  const host = new AppHost({ root: process.cwd(), dataDir: path.resolve('.kaka/unit'), vault });
  host.activeTask = {
    id: 'task',
    status: 'running',
    devices: { deviceIds: ['phone-A', 'phone-B'] },
    steps: [],
  };
  host.taskAbort = new AbortController();
  let started = false;
  host.media.start = async () => {
    started = true;
  };
  await assert.rejects(host.agentCall('media_capture_start', { device: 'other', kind: 'audio' }), /授权设备/);
  await assert.rejects(host.agentCall('media_capture_start', { kind: 'audio' }), /明确提供/);
  host.taskAbort.abort();
  await assert.rejects(host.agentCall('media_capture_start', { device: 'phone-A', kind: 'audio' }), /停止/);
  assert.equal(started, false);
});

test('media signatures do not allow arbitrary files to be passed off as phone media', () => {
  assert.equal(mediaMime(wav, 'a.wav'), 'audio/wav');
  assert.equal(mediaMime(mp4, 'a.mp4'), 'video/mp4');
  assert.equal(mediaMime(png, 'a.png'), 'image/png');
  assert.throws(() => mediaMime(Buffer.from('private data'), 'a.mp4'), /不是可识别/);
});

test('manual takeover while screen status is pending prevents a recorder from starting later', async (t) => {
  const { dir, store } = await files(t);
  let release,
    spawned = false;
  const status = new Promise((resolve) => {
    release = resolve;
  });
  const media = new MediaService({
    dataDir: dir,
    attachments: store,
    vault,
    device: { status: () => status },
    spawnCapture: () => {
      spawned = true;
    },
  });
  const task = { id: 'task' };
  const pending = media.start(task, { device: 'phone-A', kind: 'audio' });
  await media.cancelCaptures(task);
  release({ screenOff: true, locked: false });
  await assert.rejects(pending, /人工操作/);
  assert.equal(spawned, false);
});

test('host starts the recorder before pressing the observed Play target through the existing phone gate', async () => {
  const host = new AppHost({ root: process.cwd(), dataDir: path.resolve('.kaka/unit'), vault });
  host.state = { serial: 'phone-A', settings: { phoneObservationMode: 'accessibility' } };
  host.activeTask = {
    id: 'task',
    status: 'running',
    serial: 'phone-A',
    devices: { deviceIds: ['phone-A'] },
    steps: [],
    actionCount: 0,
  };
  host.taskAbort = new AbortController();
  host.persist = async () => {};
  host.changed = () => {};
  const events = [];
  host.media.start = async () => {
    events.push('recorder-ready');
    host.media.captures.set('recording', { taskId: 'task', device: 'phone-A' });
    return { content: [{ type: 'text', text: '{"id":"recording"}' }] };
  };
  host.mobile.call = async (name, args) => {
    events.push(name);
    assert.equal(args.device, 'phone-A');
    assert.equal(args.x, 100);
    return { content: [] };
  };
  host.device.sleepDisplay = async () => ({ screenOff: true });
  await host.agentCall('media_capture_start', {
    device: 'phone-A',
    kind: 'audio',
    playAt: { x: 100, y: 200 },
  });
  assert.deepEqual(events, ['recorder-ready', 'mobile_click_on_screen_at_coordinates']);
  assert.equal(host.activeTask.actionCount, 1);
});

test('an expired recorder cannot press Play and miss the beginning of the requested media', async () => {
  const host = new AppHost({ root: process.cwd(), dataDir: path.resolve('.kaka/unit'), vault });
  host.state = { serial: 'phone-A' };
  host.activeTask = {
    id: 'task',
    status: 'running',
    serial: 'phone-A',
    devices: { deviceIds: ['phone-A'] },
    steps: [],
  };
  host.taskAbort = new AbortController();
  host.persist = async () => {};
  host.changed = () => {};
  let clicked = false;
  host.media.start = async () => ({ content: [{ type: 'text', text: '{"id":"expired"}' }] });
  host.mobile.call = async () => {
    clicked = true;
  };
  await assert.rejects(
    host.agentCall('media_capture_start', { device: 'phone-A', kind: 'audio', playAt: { x: 10, y: 20 } }),
    /已经结束/,
  );
  assert.equal(clicked, false);
});

test('playback capture accepts a longer requested duration and remains cancelable', async (t) => {
  const { dir, store } = await files(t),
    children = [],
    task = { id: 'long-recording' },
    controller = new AbortController();
  const media = new MediaService({
    dataDir: dir,
    attachments: store,
    vault,
    device: {
      status: async () => ({ screenOff: true, locked: false }),
      sleepDisplay: async () => ({ screenOff: true, locked: false }),
      scrcpyPath: () => '/fixture/scrcpy',
      adbPath: () => '/fixture/adb',
    },
    spawnCapture: (_exe, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {
        queueMicrotask(() => child.emit('close', 1));
        return true;
      };
      children.push({ child, args });
      queueMicrotask(() => child.stderr.emit('data', Buffer.from('Recording started')));
      return child;
    },
  });
  await media.start(task, { device: 'phone-A', kind: 'audio', seconds: 45 }, controller.signal);
  assert.ok(children[0].args.includes('--time-limit=45'));
  controller.abort();
  await media.closeTask(task);
  assert.equal(media.captures.size, 0);
});
