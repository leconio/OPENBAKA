import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SkillLibrary, parseSkill, resourceName } from '../../packages/host/src/skills.mjs';
import { skillRunPrompt } from '../../packages/host/src/runtime.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { publicTask } from '../../packages/host/src/storage.mjs';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-skills-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('kaka-skills-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const library = new SkillLibrary(directory);
  await library.initialize();
  return { directory, library };
}
const input = {
  title: 'Price comparison',
  description: 'Compare the same item across apps',
  body: '# Steps\nConfirm the item, then compare total prices.',
  enabled: true,
};

test('create, update, reload, disable and remove skills while retaining immutable task versions', async (t) => {
  const { library, directory } = await fixture(t);
  const first = await library.save(input),
    snapshot = library.bind({ mode: 'selected', id: first.id });
  assert.equal((await library.details(first.id)).body, input.body);
  const updated = await library.save({ ...input, id: first.id, body: 'New instructions' });
  assert.notEqual(first.revision, updated.revision);
  assert.match((await library.readBound(snapshot, first.id)).text, /Confirm the item/);
  await library.setEnabled(first.id, false);
  assert.deepEqual(library.bind().catalog, []);
  assert.throws(() => library.bind({ mode: 'selected', id: first.id }), /启用/);
  const reloaded = new SkillLibrary(directory);
  await reloaded.initialize();
  assert.equal(reloaded.get(first.id).enabled, false);
  await library.remove(first.id);
  assert.equal(library.snapshot().items.length, 0);
  assert.match((await library.readBound(snapshot, first.id)).text, /Confirm the item/);
});

test('import/export preserves scripts, references and custom frontmatter without executing files', async (t) => {
  const { library, directory } = await fixture(t),
    source = path.join(directory, 'import');
  await fs.mkdir(path.join(source, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(source, 'references'));
  await fs.writeFile(
    path.join(source, 'SKILL.md'),
    '---\nname: flight-search\ntitle: 查机票\ndescription: Compare flights\ncustom: retained\n---\n\nRead references/rules.md and scripts/example.js.',
  );
  await fs.writeFile(path.join(source, 'references/rules.md'), 'Record dates and baggage.');
  await fs.writeFile(path.join(source, 'scripts/example.js'), 'throw new Error("MUST NOT EXECUTE");');
  const item = await library.importFile(path.join(source, 'SKILL.md'));
  const snapshot = library.bind({ mode: 'selected', id: item.id });
  assert.match((await library.readBound(snapshot, item.id, 'scripts/example.js')).text, /MUST NOT EXECUTE/);
  await library.save({ ...input, id: item.id, title: 'Updated', body: 'Updated steps' });
  assert.equal((await library.details(item.id)).metadata.custom, 'retained');
  const destination = path.join(directory, 'export');
  await fs.mkdir(destination);
  const exported = await library.exportTo(item.id, destination);
  assert.equal(
    await fs.readFile(path.join(exported.path, 'scripts/example.js'), 'utf8'),
    'throw new Error("MUST NOT EXECUTE");',
  );
  await assert.rejects(library.exportTo(item.id, destination), /EEXIST/);
  const second = await library.importFile(path.join(exported.path, 'SKILL.md'));
  assert.notEqual(second.id, item.id);
});

test('skills reject invalid metadata, aliases, paths and unsupported resources', async (t) => {
  const { library, directory } = await fixture(t);
  for (const name of [
    '../secret',
    '/etc/passwd',
    'C:/test',
    'scripts/../x',
    'scripts\\x',
    '.versions/x',
    'a//b',
    'NUL.txt',
  ])
    assert.throws(() => resourceName(name));
  for (const document of [
    'No header',
    '---\nname: ../escape\ndescription: x\n---\nbody',
    '---\nname: test\ndescription: &a [*a]\n---\nbody',
  ])
    assert.throws(() => parseSkill(document));
  await assert.rejects(library.save({ ...input, body: '' }));
  const source = path.join(directory, 'binary');
  await fs.mkdir(path.join(source, 'assets'), { recursive: true });
  await fs.writeFile(path.join(source, 'SKILL.md'), '---\nname: binary\ndescription: x\n---\nbody');
  await fs.writeFile(path.join(source, 'assets/file.bin'), Buffer.from([0, 1, 2]));
  await assert.rejects(library.importFile(path.join(source, 'SKILL.md')), /文本/);
});

test('revision tampering and cross-task skill access are refused', async (t) => {
  const { library } = await fixture(t),
    item = await library.save(input),
    context = library.bind();
  await assert.rejects(library.readBound({ mode: 'none', catalog: [] }, item.id), /任务范围/);
  await assert.rejects(library.readBound(context, item.id, 'references/missing.md'), /不存在/);
  await fs.writeFile(path.join(library.versions, item.revision + '.json'), '{}');
  await assert.rejects(library.readBound(context, item.id), /校验/);
});

test('manual folder edits become new versions only after refresh', async (t) => {
  const { library } = await fixture(t),
    item = await library.save(input),
    old = library.bind();
  const file = path.join(library.folder(item.id), 'SKILL.md');
  await fs.writeFile(
    file,
    (await fs.readFile(file, 'utf8')).replace('Confirm the item', 'Identify the item'),
  );
  assert.equal(library.get(item.id).revision, item.revision);
  await library.refresh();
  assert.notEqual(library.get(item.id).revision, item.revision);
  assert.match((await library.readBound(old, item.id)).text, /Confirm the item/);
});

test('agent skill reads use the host gate, record use and stop at task boundaries', async (t) => {
  const { library } = await fixture(t),
    item = await library.save(input);
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/unused-skill-host', vault: {} });
  host.skills = library;
  host.persist = async () => {};
  host.changed = () => {};
  host.taskAbort = new AbortController();
  const task = {
    id: 'task',
    status: 'running',
    steps: [],
    skillContext: library.bind({ mode: 'selected', id: item.id }),
  };
  host.activeTask = task;
  const catalog = JSON.parse((await host.agentCall('skill_list', {})).content[0].text);
  assert.equal(catalog.skills[0].id, item.id);
  const result = JSON.parse((await host.agentCall('skill_read', { id: item.id })).content[0].text);
  assert.match(result.text, /Confirm the item/);
  assert.equal(task.skillsUsed[0].revision, item.revision);
  assert.equal(task.steps[0].name, 'skill_read');
  const exposed = publicTask({ ...task, model: {}, route: 'encrypted' });
  assert.equal(exposed.skillContext, undefined);
  assert.equal(exposed.skillSelection.id, item.id);
  host.taskAbort.abort();
  await assert.rejects(host.agentCall('skill_read', { id: item.id }), /停止/);
  assert.match(skillRunPrompt(task.skillContext), /does not disable other tools/);
  assert.match(skillRunPrompt({ mode: 'none', catalog: [] }), /Do not apply skills from earlier turns/);
});

test('queued tasks pin available skill versions and reject disabled explicit selections', async (t) => {
  const { library } = await fixture(t),
    item = await library.save(input);
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/unused-skill-queue', vault: {} });
  host.skills = library;
  host.state = {
    settings: { aliases: {}, queueLimit: 5 },
    models: [{ id: 'model', model: 'model' }],
    selectedModel: 'model',
    tasks: [],
    sessions: [],
    draftSkill: { mode: 'selected', id: item.id },
  };
  host.devices = [];
  host.queuePaused = true;
  host.persist = async () => {};
  host.changed = () => {};
  await host.enqueue({ prompt: 'Compare this item' });
  const task = host.state.tasks[0];
  assert.equal(task.skillContext.catalog[0].revision, item.revision);
  await library.save({ ...input, id: item.id, body: 'Changed after queueing' });
  assert.match((await library.readBound(task.skillContext, item.id)).text, /Confirm the item/);
  await library.setEnabled(item.id, false);
  await assert.rejects(
    host.enqueue({ prompt: 'Again', skillSelection: { mode: 'selected', id: item.id } }),
    /启用/,
  );
});

test('editing detects an external change and a stale editor without overwriting either version', async (t) => {
  const { library } = await fixture(t),
    item = await library.save(input),
    file = path.join(library.folder(item.id), 'SKILL.md');
  const external = (await fs.readFile(file, 'utf8')).replace('Confirm the item', 'External edit');
  await fs.writeFile(file, external);
  await assert.rejects(library.save({ ...input, id: item.id, body: 'Stale UI edit' }), /刷新/);
  assert.equal(await fs.readFile(file, 'utf8'), external);
  await library.refresh();
  await assert.rejects(library.save({ ...input, id: item.id, revision: item.revision }), /刷新/);
});

test('a selected skill is guidance and does not gate ordinary phone actions', async (t) => {
  const { library } = await fixture(t),
    item = await library.save(input);
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/unused-skill-action', vault: {} });
  host.skills = library;
  host.persist = async () => {};
  host.changed = () => {};
  host.taskAbort = new AbortController();
  host.state = { settings: { phoneObservationMode: 'accessibility' }, wechat: {} };
  host.activeTask = {
    id: 'task',
    source: 'desktop',
    status: 'running',
    steps: [],
    actionCount: 0,
    serial: 'A',
    devices: { deviceIds: ['A'] },
    skillContext: library.bind({ mode: 'selected', id: item.id }),
  };
  const dispatched = [];
  host.mobile.call = async (name) => {
    dispatched.push(name);
    return { content: [] };
  };
  host.device.sleepDisplay = async () => ({ screenOff: true });
  await host.agentCall('mobile_click_on_screen_at_coordinates', { device: 'A', x: 1, y: 1 });
  assert.deepEqual(dispatched, ['mobile_click_on_screen_at_coordinates', 'mobile_list_elements_on_screen']);
  await host.agentCall('skill_read', { id: item.id });
  await host.agentCall('mobile_click_on_screen_at_coordinates', { device: 'A', x: 1, y: 1 });
  assert.deepEqual(dispatched, [
    'mobile_click_on_screen_at_coordinates',
    'mobile_list_elements_on_screen',
    'mobile_click_on_screen_at_coordinates',
    'mobile_list_elements_on_screen',
  ]);
});

test('junctions cannot import outside files or redirect an existing skill write', async (t) => {
  const { library, directory } = await fixture(t),
    item = await library.save(input),
    outside = path.join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'private.txt'), 'private fixture');
  const folder = library.folder(item.id),
    original = await fs.readFile(path.join(folder, 'SKILL.md'), 'utf8');
  try {
    await fs.symlink(
      outside,
      path.join(folder, 'scripts'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Directory links unavailable on this host');
      return;
    }
    throw error;
  }
  await assert.rejects(library.save({ ...input, id: item.id, body: 'Must not overwrite' }), /符号链接/);
  assert.equal(await fs.readFile(path.join(folder, 'SKILL.md'), 'utf8'), original);
  await assert.rejects(library.importFile(path.join(folder, 'SKILL.md')), /符号链接/);
  assert.equal(await fs.readFile(path.join(outside, 'private.txt'), 'utf8'), 'private fixture');
});

test('large deeply nested skill packages and more than 100 workflows retain frozen revisions', async (t) => {
  const { library, directory } = await fixture(t),
    source = path.join(directory, 'large-import');
  await fs.mkdir(path.join(source, 'references/a/b/c/d/e/f'), { recursive: true });
  const body = 'Verified procedure.\n'.repeat(8000);
  await fs.writeFile(
    path.join(source, 'SKILL.md'),
    '---\nname: large-workflow\ntitle: Large\ndescription: Large reusable procedure\n---\n\n' + body,
  );
  for (let index = 0; index < 40; index++)
    await fs.writeFile(path.join(source, 'references', 'ref-' + index + '.txt'), 'reference '.repeat(3500));
  await fs.writeFile(path.join(source, 'references/a/b/c/d/e/f/deep.txt'), 'deep resource');
  const item = await library.importFile(path.join(source, 'SKILL.md'));
  assert.equal((await library.details(item.id)).body, body.trim());
  assert.equal(item.files.length, 42);
  const bound = library.bind({ mode: 'selected', id: item.id });
  assert.equal(
    (await library.readBound(bound, item.id, 'references/a/b/c/d/e/f/deep.txt')).text,
    'deep resource',
  );
  await Promise.all(
    Array.from({ length: 100 }, (_, index) => library.save({ ...input, title: 'Workflow ' + index })),
  );
  const reloaded = new SkillLibrary(directory);
  await reloaded.initialize();
  assert.equal(reloaded.snapshot().items.length, 101);
  assert.equal(reloaded.snapshot().issues.length, 0);
});
