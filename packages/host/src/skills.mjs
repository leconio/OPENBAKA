import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';
import { t as tr } from '../../i18n/src/index.mjs';

const idPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const packageText = (files) =>
  JSON.stringify({
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  });
const decoder = new TextDecoder('utf-8', { fatal: true });

export function resourceName(value = 'SKILL.md') {
  if (
    typeof value !== 'string' ||
    value.length > 240 ||
    /[\\:\x00-\x1f<>"|?*]/.test(value) ||
    value.startsWith('/')
  )
    throw Error(tr('host.invalidSkillFile'));
  if (
    value
      .split('/')
      .some(
        (part) =>
          !part ||
          part.startsWith('.') ||
          part !== part.trim() ||
          part.endsWith('.') ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw Error(tr('host.invalidSkillFile'));
  return value;
}

export function parseSkill(document) {
  if (typeof document !== 'string') throw Error(tr('host.skillDocumentLarge'));
  const match = document.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match) throw Error(tr('host.skillMdNeeds'));
  const parsed = parseDocument(match[1], { uniqueKeys: true });
  if (parsed.errors.length) throw Error(tr('host.invalidSkillMetadata'));
  let meta;
  try {
    meta = parsed.toJS({ maxAliasCount: 0 });
  } catch {
    throw Error(tr('host.invalidSkillMetadata'));
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw Error(tr('host.invalidSkillMetadata'));
  if (typeof meta.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(meta.name))
    throw Error(tr('host.skillIdentifiersUse'));
  const title = meta.title ?? meta.name,
    description = meta.description,
    body = match[2].trim();
  if (typeof title !== 'string' || !title.trim()) throw Error(tr('host.skillNamesContain'));
  if (typeof description !== 'string' || !description.trim())
    throw Error(tr('host.skillDescriptionsContain'));
  if (!body) throw Error(tr('host.skillInstructionsContain'));
  return {
    slug: meta.name,
    title: title.trim(),
    description: description.trim(),
    body,
    document,
    metadata: meta,
  };
}

export function skillDocument({ slug, title, description, body, metadata = {} }) {
  return `---\n${stringify({ ...metadata, name: slug, title, description }).trimEnd()}\n---\n\n${body.trim()}\n`;
}

async function readText(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error(tr('host.skillFilesRegular'));
  const bytes = await fs.readFile(file);
  if (bytes.includes(0)) throw Error(tr('host.textScriptsReference'));
  try {
    return decoder.decode(bytes);
  } catch {
    throw Error(tr('host.skillFilesUse'));
  }
}

async function packageFromDirectory(directory) {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error(tr('host.invalidSkillFolder'));
  const files = Object.create(null);
  async function add(relative) {
    resourceName(relative);
    const text = await readText(path.join(directory, ...relative.split('/')));
    files[relative] = text;
  }
  async function walk(relative) {
    const entries = await fs.readdir(path.join(directory, relative), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      resourceName(name);
      if (entry.isSymbolicLink()) throw Error(tr('host.skillFilesCannot'));
      if (entry.isDirectory()) await walk(name);
      else await add(name);
    }
  }
  await add('SKILL.md');
  for (const folder of ['references', 'scripts', 'assets']) {
    const target = path.join(directory, folder);
    const child = await fs.lstat(target).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!child) continue;
    if (!child.isDirectory() || child.isSymbolicLink()) throw Error(tr('host.skillFilesCannot'));
    await walk(folder);
  }
  return { ...parseSkill(files['SKILL.md']), files };
}

export class SkillLibrary {
  constructor(dataDir, builtins = new Map()) {
    this.directory = path.resolve(dataDir, 'skills');
    this.versions = path.join(this.directory, '.versions');
    this.entries = new Map();
    this.builtins = builtins;
    this.issues = [];
    this.flags = {};
    this.chain = Promise.resolve();
  }
  serial(work) {
    const result = this.chain.catch(() => {}).then(work);
    this.chain = result.catch(() => {});
    return result;
  }
  folder(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw Error(tr('host.skillFound'));
    return path.join(this.directory, id);
  }
  async atomic(file, text) {
    await this.managedParent(file);
    const temporary = file + '.' + randomUUID() + '.tmp';
    await fs.writeFile(temporary, text, { mode: 0o600 });
    await fs.rename(temporary, file);
  }
  async initialize() {
    await fs.mkdir(this.directory, { recursive: true });
    const root = await fs.lstat(this.directory);
    if (!root.isDirectory() || root.isSymbolicLink()) throw Error(tr('host.invalidSkillFolder'));
    await fs.mkdir(this.versions, { recursive: true });
    const versions = await fs.lstat(this.versions);
    if (!versions.isDirectory() || versions.isSymbolicLink()) throw Error(tr('host.invalidSkillFolder'));
    try {
      this.flags = JSON.parse(await fs.readFile(path.join(this.directory, 'index.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw Error(tr('host.cannotReadSkill'));
    }
    if (!this.flags || Array.isArray(this.flags) || typeof this.flags !== 'object')
      throw Error(tr('host.cannotReadSkill'));
    await this.refresh();
  }
  async remember(id, item, store = true, directory = this.folder(id)) {
    const text = packageText(item.files),
      files = JSON.parse(text).files,
      revision = hash(text),
      file = path.join(this.versions, revision + '.json');
    if (!(await fs.stat(file).catch(() => null))) await this.atomic(file, text);
    const modified = await fs.stat(path.join(directory, 'SKILL.md'));
    const builtin = this.builtins.has(id);
    const entry = {
      id,
      slug: item.slug,
      title: item.title,
      description: item.description,
      revision,
      enabled: this.flags[id] === true || (builtin && this.flags[id] !== false),
      ...(builtin ? { builtin: true } : {}),
      updatedAt: modified.mtime.toISOString(),
      files: Object.keys(files),
    };
    if (store) this.entries.set(id, entry);
    return entry;
  }
  refresh() {
    return this.serial(async () => {
      const entries = await fs.readdir(this.directory, { withFileTypes: true });
      const next = new Map(),
        issues = [];
      for (const [id, directory] of this.builtins) {
        try {
          next.set(id, await this.remember(id, await packageFromDirectory(directory), false, directory));
        } catch (error) {
          issues.push({ id, error: String(error.message).slice(0, 500) });
        }
      }
      for (const folder of entries
        .filter(
          (entry) => entry.isDirectory() && idPattern.test(entry.name) && !this.builtins.has(entry.name),
        )
        .sort((a, b) => a.name.localeCompare(b.name))) {
        try {
          next.set(
            folder.name,
            await this.remember(folder.name, await packageFromDirectory(this.folder(folder.name)), false),
          );
        } catch (error) {
          issues.push({ id: folder.name, error: String(error.message).slice(0, 500) });
        }
      }
      this.entries = next;
      this.issues = issues;
      return this.snapshot();
    });
  }
  snapshot() {
    return {
      items: [...this.entries.values()]
        .map((entry) => structuredClone(entry))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      issues: structuredClone(this.issues),
    };
  }
  get(id) {
    const item = this.entries.get(id);
    if (!item) throw Error(tr('host.skillFound'));
    return item;
  }
  async details(id) {
    const entry = this.get(id);
    const content = await this.readRevision(entry.revision);
    return { ...structuredClone(entry), ...parseSkill(content.files['SKILL.md']) };
  }
  async readRevision(revision) {
    if (!/^[a-f0-9]{64}$/.test(revision || '')) throw Error(tr('host.invalidSkillRevision'));
    const file = path.join(this.versions, revision + '.json');
    await this.managedParent(file);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error(tr('host.invalidSkillRevision'));
    const text = await fs.readFile(file, 'utf8');
    if (hash(text) !== revision) throw Error(tr('host.skillRevisionFailed'));
    return JSON.parse(text);
  }
  async persistFlags() {
    await this.atomic(path.join(this.directory, 'index.json'), JSON.stringify(this.flags, null, 2));
  }
  async managedParent(file) {
    const relative = path.relative(this.directory, path.dirname(file));
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error(tr('host.invalidSkillFile'));
    let target = this.directory;
    for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
      if (part) target = path.join(target, part);
      await fs.mkdir(target, { recursive: false }).catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
      const stat = await fs.lstat(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error(tr('host.skillFilesCannot'));
    }
  }
  async writePackage(item, enabled, id = randomUUID()) {
    if (this.builtins.has(id)) throw Error(tr('host.builtWorkflowsRead'));
    const texts = Object.values(item.files);
    if (texts.some((text) => typeof text !== 'string')) throw Error(tr('host.skillContain32'));
    const directory = this.folder(id);
    for (const relative of Object.keys(item.files)) {
      resourceName(relative);
      await this.managedParent(path.join(directory, ...relative.split('/')));
    }
    for (const [relative, text] of Object.entries(item.files)) {
      resourceName(relative);
      const file = path.join(directory, ...relative.split('/'));
      await this.managedParent(file);
      await this.atomic(file, text);
    }
    this.flags[id] = enabled;
    await this.persistFlags();
    return structuredClone(await this.remember(id, item));
  }
  save(input) {
    return this.serial(async () => {
      const current = input.id ? this.get(input.id) : null;
      if (current?.builtin) throw Error(tr('host.builtWorkflowsRead'));
      if (current && input.revision !== undefined && input.revision !== current.revision)
        throw Error(tr('common.skillChangedRefresh'));
      if (
        current &&
        hash(packageText((await packageFromDirectory(this.folder(input.id))).files)) !== current.revision
      )
        throw Error(tr('common.skillChangedRefresh'));
      const slug = current?.slug || 'skill-' + randomUUID().slice(0, 8);
      if (
        typeof input.body !== 'string' ||
        typeof input.title !== 'string' ||
        typeof input.description !== 'string'
      )
        throw Error(tr('host.enterSkillName'));
      const old = current ? await this.readRevision(current.revision) : { files: {} };
      const metadata = current ? parseSkill(old.files['SKILL.md']).metadata : {};
      const document = skillDocument({
        slug,
        title: input.title.trim(),
        description: input.description.trim(),
        body: input.body,
        metadata,
      });
      const parsed = parseSkill(document);
      return this.writePackage(
        { ...parsed, files: { ...old.files, 'SKILL.md': document } },
        input.enabled ?? current?.enabled ?? true,
        input.id,
      );
    });
  }
  importFile(file) {
    return this.serial(async () => {
      if (typeof file !== 'string' || path.basename(file).toLowerCase() !== 'skill.md')
        throw Error(tr('host.chooseSkillMd'));
      const item = await packageFromDirectory(path.dirname(path.resolve(file)));
      return this.writePackage(item, true);
    });
  }
  setEnabled(id, enabled) {
    return this.serial(async () => {
      const item = this.get(id);
      this.flags[id] = enabled === true;
      await this.persistFlags();
      item.enabled = enabled === true;
      return this.snapshot();
    });
  }
  remove(id) {
    return this.serial(async () => {
      if (this.get(id).builtin) throw Error(tr('host.builtWorkflowsRead'));
      const directory = this.folder(id),
        stat = await fs.lstat(directory);
      await this.managedParent(path.join(directory, 'SKILL.md'));
      if (!stat.isDirectory() || stat.isSymbolicLink() || path.dirname(directory) !== this.directory)
        throw Error(tr('host.invalidSkillFolder'));
      await fs.rm(directory, { recursive: true });
      this.entries.delete(id);
      delete this.flags[id];
      await this.persistFlags();
      return this.snapshot();
    });
  }
  bind(selection = { mode: 'auto' }) {
    if (!selection || !['auto', 'none', 'selected'].includes(selection.mode))
      throw Error(tr('host.invalidSkillSelection'));
    const enabled = [...this.entries.values()].filter((entry) => entry.enabled);
    const entries =
      selection.mode === 'none' ? [] : selection.mode === 'selected' ? [this.get(selection.id)] : enabled;
    if (entries.some((entry) => !entry.enabled)) throw Error(tr('host.enableSkillFirst'));
    return {
      mode: selection.mode,
      catalog: entries.map(({ id, title, description, revision }) => ({ id, title, description, revision })),
    };
  }
  async readBound(context, id, file = 'SKILL.md') {
    const entry = context?.catalog?.find((item) => item.id === id);
    if (!entry) throw Error(tr('host.skillOutsideCurrent'));
    resourceName(file);
    const version = await this.readRevision(entry.revision);
    if (!Object.hasOwn(version.files, file)) throw Error(tr('host.skillFileFound'));
    return { ...entry, file, files: Object.keys(version.files), text: version.files[file] };
  }
  async exportTo(id, destination) {
    const entry = this.get(id),
      version = await this.readRevision(entry.revision);
    const directory = path.join(path.resolve(destination), entry.slug + '-' + id.slice(0, 8));
    await fs.mkdir(directory); // Never replace an existing export.
    for (const [relative, text] of Object.entries(version.files)) {
      resourceName(relative);
      const file = path.join(directory, ...relative.split('/'));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text, { flag: 'wx', mode: 0o600 });
    }
    return { path: directory };
  }
}
