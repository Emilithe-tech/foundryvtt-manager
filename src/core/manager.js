import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as foundry from './foundry.js';
import { installZip } from './releases.js';
import { IN_USE, portFree } from './runner.js';
import { foundryStatus, foundryUrl, heldLock, isLocked } from './lock.js';
import { Modules } from './modules.js';

const ART = ['otari', 'nether', 'vault', 'veil', 'forest', 'space', 'cave', 'spark', 'war'];
const newId = () => crypto.randomBytes(6).toString('hex');
const samePath = (a, b) => path.resolve(a) === path.resolve(b)
  || (process.platform === 'win32' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase());
const slug = (name) => name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'instance';

/** Everything the app can do, with no dependency on Electron. */
export class Manager extends EventEmitter {
  constructor({ store, runner, defaultRoot, node, fetch: get = fetch, gap }) {
    super();
    Object.assign(this, { store, runner, defaultRoot, node });
    this.scans = new Map();
    this.jobs = new Map();
    this.modules = new Modules(this, { get, gap });
    runner.on('change', () => this.emit('change'));
  }

  get data() { return this.store.data; }
  get root() { return this.data.root ?? this.defaultRoot; }
  dir(name) { return path.join(this.root, name); }

  instance(id) {
    const found = this.data.instances.find((i) => i.id === id);
    if (!found) throw new Error('That instance is no longer in the list.');
    return found;
  }

  version(id) { return this.data.versions.find((v) => v.id === id) ?? null; }

  async saved() { await this.store.save(); this.emit('change'); }

  job(id, text) {
    if (text) this.jobs.set(id, text); else this.jobs.delete(id);
    this.emit('change');
  }

  async refresh() {
    for (const v of this.data.versions) v.missing = !(await foundry.inspectInstall(v.path));
    await Promise.all(this.data.instances.map((i) => this.scan(i)));
    this.emit('change');
  }

  async scan(instance) {
    const [worlds, modules, systems] = await Promise.all([foundry.listWorlds, foundry.listModules, foundry.listSystems].map((list) => list(instance.dataPath)));
    const world = worlds.find((w) => w.id === instance.world);
    await Promise.all(worlds.map(async (w) => { w.picture = await foundry.worldPicture(instance.dataPath, w); }));
    const picture = instance.picture ?? (await foundry.worldPicture(instance.dataPath, world));
    this.scans.set(instance.id, { worlds, modules, systems, picture });
  }

  picture(id, worldId) {
    const scan = this.scans.get(id);
    return (worldId ? scan?.worlds.find((w) => w.id === worldId)?.picture : scan?.picture) ?? null;
  }

  /** The installed Foundry's data folder with the most worlds, unless an instance already uses it. */
  async suggestFolder(found) {
    const free = found.data.filter((d) => d.worlds && !this.data.instances.some((i) => samePath(i.dataPath, d.path)));
    const best = free.sort((a, b) => b.worlds - a.worlds)[0];
    return best ? this.checkFolder(best.path) : null;
  }

  async checkFolder(folder) {
    const dataPath = await foundry.resolveDataFolder(folder);
    if (!dataPath) throw new Error('There are no Foundry worlds or modules in that folder.');
    const [worlds, modules] = await Promise.all([foundry.listWorlds(dataPath), foundry.listModules(dataPath)]);
    const generation = foundry.newestWorld(worlds);
    return { path: dataPath, worlds: worlds.length, modules: modules.length, version: this.data.versions.find((v) => v.generation === generation)?.id ?? null };
  }

  /**
   * An instance linked to the Data folder inside a data folder starts empty. Point it at the real
   * one, unless that holds worlds from a newer Foundry than the instance runs.
   */
  async repairFolders() {
    for (const instance of this.data.instances) {
      if (instance.managed) continue;
      const real = await foundry.resolveDataFolder(instance.dataPath);
      if (!real || samePath(real, instance.dataPath) || this.data.instances.some((i) => samePath(i.dataPath, real))) continue;
      if (foundry.newestWorld(await foundry.listWorlds(real)) > (this.version(instance.versionId)?.generation ?? 0)) continue;
      Object.assign(instance, { dataPath: real, world: null });
      await this.scan(instance);
    }
    await this.saved();
  }

  /** The Foundry outside the manager that has this instance's data folder open. */
  async openElsewhere(id) {
    const { dataPath } = this.instance(id);
    if (!(await isLocked(dataPath))) return null;
    const url = await foundryUrl(dataPath);
    const { port } = new URL(url);
    if (this.data.instances.some((i) => String(i.port) === port && this.runner.status(i.id) !== 'stopped')) return null;
    const status = await foundryStatus(url);
    return status && { url, world: (await foundry.listWorlds(dataPath)).find((w) => w.id === status.world)?.title ?? null };
  }

  locked(instance) { return isLocked(instance.dataPath); }

  async notInUse(instance, doing) {
    if (this.runner.status(instance.id) !== 'stopped') throw new Error(`Stop ${instance.name} before ${doing}.`);
    if (await heldLock(instance.dataPath)) throw new Error(`${instance.name} is open in another Foundry. Close it before ${doing}.`);
  }

  /** Copy modules this instance does not have from the other instances. */
  async addModules(id, wanted) {
    const instance = this.instance(id);
    if (this.jobs.has(id)) throw new Error(`${instance.name} is busy.`);
    await this.notInUse(instance, 'copying modules');
    const plan = new Map();
    for (const moduleId of new Set(wanted)) {
      const source = this.data.instances.find((i) => i.id !== id && this.scans.get(i.id)?.modules.some((m) => m.id === moduleId));
      if (!source) continue;
      plan.set(source, [...(plan.get(source) ?? []), moduleId]);
    }
    for (const source of plan.keys()) await this.notInUse(source, 'copying modules');
    this.job(id, 'Copying modules');
    try {
      for (const [source, ids] of plan) await foundry.copyModules({ from: source.dataPath, to: instance.dataPath, ids, onStep: (t) => this.job(id, t) });
    } finally {
      await this.scan(instance);
      this.job(id, null);
    }
  }

  /** When the Foundry installed on this computer is in use, list its data folder too. */
  async adoptLocal(found) {
    const local = this.data.versions.find((v) => found.installs.some((i) => samePath(i.appPath, v.appPath)));
    if (!local) return;
    for (const { path: dir, worlds } of found.data) {
      const listed = this.data.instances.some((i) => samePath(i.dataPath, dir));
      if (listed || !worlds || this.data.dismissed.some((d) => samePath(d, dir))) continue;
      const selected = this.data.selected;
      const names = new Set(this.data.instances.map((i) => i.name));
      let name = 'My Foundry';
      for (let n = 2; names.has(name); n++) name = `My Foundry ${n}`;
      await this.createInstance({ source: 'folder', folder: dir, name, versionId: local.id, port: await this.nextPort(), who: 'me' });
      if (selected) await this.select(selected);
    }
  }

  // Versions

  async addVersion(dir, managed = false) {
    const found = await foundry.inspectInstall(dir);
    if (!found) throw new Error('There is no Foundry program in that folder.');
    const known = this.data.versions.find((v) => samePath(v.appPath, found.appPath));
    if (known) return known;
    const entry = { id: newId(), path: dir, managed, ...found };
    this.data.versions.push(entry);
    this.data.versions.sort((a, b) => b.build - a.build);
    await this.saved();
    return entry;
  }

  async addZip(zip) {
    const found = await installZip(zip, this.dir('Versions'));
    return this.addVersion(path.join(this.dir('Versions'), found.version), true);
  }

  async removeVersion(id) {
    const v = this.version(id);
    if (!v) return;
    const user = this.data.instances.find((i) => i.versionId === id);
    if (user) throw new Error(`${user.name} uses ${v.version}. Move it to another version first.`);
    if (v.managed) await fs.rm(v.path, { recursive: true, force: true });
    this.data.versions = this.data.versions.filter((x) => x.id !== id);
    await this.saved();
  }

  // Instances

  async nextPort() {
    const used = new Set(this.data.instances.map((i) => i.port));
    for (let port = 30000; port < 30100; port++) {
      if (!used.has(port) && (await portFree(port))) return port;
    }
    return 30100;
  }

  async #checked({ name, versionId, port, who }, self = null) {
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('Give the instance a name.');
    if (!this.version(versionId)) throw new Error('Choose a Foundry version.');
    const number = Number(port);
    if (!Number.isInteger(number) || number < 1024 || number > 65535) throw new Error('The port has to be a number from 1024 to 65535.');
    const clash = this.data.instances.find((i) => i.id !== self && i.port === number);
    if (clash) throw new Error(`${clash.name} already uses port ${number}.`);
    return { name: clean, versionId, port: number, who: who === 'players' ? 'players' : 'me' };
  }

  async createInstance({ source, folder, from, world, modules, ...rest }) {
    const fields = await this.#checked(rest);
    const id = newId();
    let dataPath;
    let chosen = null;
    let fresh = false;
    if (source === 'folder') {
      if (!folder) throw new Error('Choose a data folder.');
      dataPath = await foundry.resolveDataFolder(folder);
      if (!dataPath) throw new Error('There are no Foundry worlds or modules in that folder.');
      const taken = this.data.instances.find((i) => samePath(i.dataPath, dataPath));
      if (taken) throw new Error(`${taken.name} already uses that folder.`);
      this.data.dismissed = this.data.dismissed.filter((d) => !samePath(d, dataPath));
    } else {
      let name = slug(fields.name);
      for (let n = 2; await fs.stat(path.join(this.dir('Instances'), name)).then(() => true, () => false); n++) name = `${slug(fields.name)}-${n}`;
      dataPath = path.join(this.dir('Instances'), name);
      fresh = true;
      try {
        if (source === 'copy') {
          const origin = this.instance(from);
          await this.notInUse(origin, 'copying a world from it');
          const info = (await foundry.listWorlds(origin.dataPath)).find((w) => w.id === world);
          if (!info) throw new Error('Choose a world to copy.');
          if (foundry.worldFit(info, this.version(fields.versionId).version) === 'blocked') {
            throw new Error(`${info.title} was last saved in Foundry ${info.core}. It cannot be opened in an older version.`);
          }
          await foundry.copyWorld({ from: origin.dataPath, worldId: world, to: dataPath, modules, onStep: (t) => this.job('create', t) });
          chosen = world;
        } else {
          await foundry.createDataFolder(dataPath);
        }
      } catch (err) {
        await fs.rm(dataPath, { recursive: true, force: true });
        throw err;
      } finally { this.job('create', null); }
    }
    const instance = {
      id, ...fields, dataPath, managed: fresh, world: chosen, picture: null,
      art: ART[this.data.instances.length % ART.length], lastPlayed: null, playsets: {}, versions: {}, applied: {}
    };
    this.data.instances.push(instance);
    this.data.selected = id;
    await this.scan(instance);
    if (!instance.world) {
      const latest = this.scans.get(id).worlds.filter((w) => w.lastPlayed)
        .sort((a, b) => (Date.parse(b.lastPlayed) || 0) - (Date.parse(a.lastPlayed) || 0))[0];
      instance.world = latest?.id ?? this.scans.get(id).worlds[0]?.id ?? null;
      await this.scan(instance);
    }
    await this.saved();
    return instance;
  }

  async updateInstance(id, changes) {
    const instance = this.instance(id);
    if (this.runner.status(id) !== 'stopped') throw new Error(`Stop ${instance.name} before changing it.`);
    const fields = await this.#checked({ ...instance, ...changes }, id);
    Object.assign(instance, fields);
    if ('world' in changes) instance.world = this.scans.get(id)?.worlds.some((w) => w.id === changes.world) ? changes.world : null;
    if ('picture' in changes) instance.picture = changes.picture;
    await this.scan(instance);
    await this.saved();
  }

  async setPicture(id, file) {
    const dir = this.dir('Pictures');
    await fs.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${id}-${Date.now()}${path.extname(file).toLowerCase()}`);
    await fs.copyFile(file, target);
    const old = this.instance(id).picture;
    this.instance(id).picture = target;
    if (old && path.dirname(old) === dir) await fs.rm(old, { force: true });
    await this.scan(this.instance(id));
    await this.saved();
  }

  /** Takes the instance off the list. Its data folder stays where it is. */
  async removeInstance(id) {
    const instance = this.instance(id);
    if (this.runner.status(id) !== 'stopped') throw new Error(`Stop ${instance.name} before removing it.`);
    if (!instance.managed) this.data.dismissed.push(instance.dataPath);
    this.data.instances = this.data.instances.filter((i) => i.id !== id);
    this.scans.delete(id);
    if (this.data.selected === id) this.data.selected = this.data.instances[0]?.id ?? null;
    await this.saved();
  }

  async select(id) { this.instance(id); this.data.selected = id; await this.saved(); }
  async setLayout(layout) { this.data.layout = layout === 'bench' ? 'bench' : 'stage'; await this.saved(); }
  async setRoot(dir) { this.data.root = dir; await this.saved(); }

  // Playing

  /** Returns { confirm } when the world would be changed for good, { playset } when its modules need a decision, otherwise { url }. */
  async play(id, { upgrade = false, playset = {} } = {}) {
    const instance = this.instance(id);
    if (this.runner.status(id) !== 'stopped' || this.jobs.has(id)) throw new Error(`${instance.name} is already running.`);
    const version = this.version(instance.versionId);
    if (!version || !(await foundry.inspectInstall(version.path))) throw new Error('The Foundry version for this instance is missing. Choose another one.');
    if (instance.who === 'players') {
      const other = this.data.instances.find((i) => i.id !== id && i.who === 'players' && this.runner.status(i.id) !== 'stopped');
      if (other) throw new Error(`${other.name} is open to players. A Foundry licence covers one open game at a time, so stop it first or set this one to Only you.`);
    }
    this.job(id, 'Starting');
    try {
      const elsewhere = await this.openElsewhere(id);
      if (elsewhere) return { elsewhere };
      if (await heldLock(instance.dataPath, { onWait: () => this.job(id, 'Waiting for Foundry to close') })) throw new Error(IN_USE);
      this.job(id, 'Starting');
      await this.scan(instance);
      const world = this.scans.get(id).worlds.find((w) => w.id === instance.world);
      if (instance.world && !world) throw new Error('The world for this instance is missing. Choose another one.');
      if (!world && foundry.newestWorld(this.scans.get(id).worlds) > version.generation) {
        throw new Error(`This folder has worlds from Foundry ${foundry.newestWorld(this.scans.get(id).worlds)}, which ${version.version} would damage. Choose a world to play, or use the newer Foundry.`);
      }
      const fit = foundry.worldFit(world, version.version);
      if (fit === 'blocked') throw new Error(`${world.title} was last saved in Foundry ${world.core}. It cannot be opened in ${version.version}.`);
      if (fit === 'upgrade') {
        if (!upgrade) return { confirm: { world: world.title, from: world.core, to: version.version } };
        this.job(id, 'Backing up the world');
        await foundry.backUpWorld({ dataPath: instance.dataPath, worldId: world.id, backups: path.join(this.dir('Backups'), instance.id) });
      }
      const node = await this.node(version.generation);
      if (world) {
        const question = await this.modules.apply({ instance, world, version, node, ...playset });
        if (question) return { playset: question };
      }
      this.job(id, 'Starting');
      const url = await this.runner.start({
        id, node, main: version.main, dataPath: instance.dataPath, port: instance.port, world: world?.id, open: instance.who === 'players'
      });
      instance.lastPlayed = new Date().toISOString();
      await this.store.save();
      return { url };
    } finally { this.job(id, null); }
  }

  async stop(id) {
    await this.runner.stop(id);
    const instance = this.data.instances.find((i) => i.id === id);
    if (!instance) return;
    await this.scan(instance);
    const { worlds } = this.scans.get(id);
    if (!instance.world && worlds.length === 1) { instance.world = worlds[0].id; await this.scan(instance); }
    await this.saved();
  }

  view() {
    return {
      layout: this.data.layout,
      root: this.root,
      selected: this.data.instances.some((i) => i.id === this.data.selected) ? this.data.selected : this.data.instances[0]?.id ?? null,
      versions: this.data.versions.map(({ id, version, generation, build, managed, missing, path: p }) => ({ id, version, generation, build, managed, missing: !!missing, path: p })),
      instances: this.data.instances.map((i) => {
        const scan = this.scans.get(i.id) ?? { worlds: [], modules: [], systems: [], picture: null };
        return {
          ...i,
          picture: undefined,
          hasPicture: !!scan.picture,
          pictureKey: scan.picture ? crypto.createHash('sha1').update(scan.picture).digest('hex').slice(0, 10) : null,
          version: this.version(i.versionId)?.version ?? null,
          generation: this.version(i.versionId)?.generation ?? null,
          worlds: scan.worlds.map(({ background, picture, ...w }) => ({ ...w, hasPicture: !!picture })),
          modules: scan.modules,
          systems: scan.systems,
          applied: undefined,
          status: this.runner.status(i.id),
          job: this.jobs.get(i.id) ?? null
        };
      }),
      ...this.modules.view(),
      creating: this.jobs.get('create') ?? null
    };
  }
}
