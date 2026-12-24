import crypto from 'node:crypto';
import path from 'node:path';
import * as foundry from './foundry.js';
import { Library } from './library.js';
import { Catalog, compareVersions, fits, isVerified, sameVersion } from './packages.js';
import { modulesOn, setModulesOn } from './world-modules.js';

const KINDS = ['systems', 'modules'];
const sameSet = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

/** Playsets, the version of each module an instance uses, and updates. */
export class Modules {
  constructor(manager, { get, gap }) {
    this.manager = manager;
    this.get = get;
    this.catalog = new Catalog({ file: path.join(manager.defaultRoot, 'packages.json'), fetch: get, gap });
    this.checking = null;
    this.working = null;
  }

  get data() { return this.manager.data; }
  get library() { return new Library(this.manager.dir('Library')); }

  playset(id) {
    const found = this.data.playsets.find((p) => p.id === id);
    if (!found) throw new Error('That playset is no longer in the list.');
    return found;
  }

  playsetFor(instance, world = instance.world) {
    return (world && this.data.playsets.find((p) => p.id === instance.playsets[world])) || null;
  }

  installed(instance, kind, id) { return this.manager.scans.get(instance.id)?.[kind].find((m) => m.id === id) ?? null; }
  title(kind, id) {
    for (const i of this.data.instances) { const m = this.installed(i, kind, id); if (m) return m.title; }
    return id;
  }

  // Playsets

  #freeName(wanted) {
    const base = String(wanted ?? '').trim().slice(0, 80) || 'New playset';
    let name = base;
    for (let n = 2; this.data.playsets.some((p) => p.name === name); n++) name = `${base} ${n}`;
    return name;
  }

  async #tools(instance) {
    const version = this.manager.version(instance.versionId);
    if (!version) throw new Error('The Foundry version for this instance is missing. Choose another one.');
    if (version.generation < 11) throw new Error('Playsets need Foundry 11 or later.');
    return { node: await this.manager.node(version.generation), main: version.main, dataPath: instance.dataPath };
  }

  /** Make a playset from the modules a world has on, from another playset, or with nothing in it. */
  async create({ instance: instanceId, world, copy, name } = {}) {
    const playset = { id: crypto.randomBytes(6).toString('hex'), name: '', modules: {} };
    if (copy) {
      const from = this.playset(copy);
      Object.assign(playset, { name: this.#freeName(from.name), modules: { ...from.modules } });
    } else if (instanceId) {
      const instance = this.manager.instance(instanceId);
      const info = this.manager.scans.get(instanceId)?.worlds.find((w) => w.id === world);
      if (!info) throw new Error('Choose a world first.');
      await this.manager.notInUse(instance, 'reading its modules');
      const on = await modulesOn({ ...(await this.#tools(instance)), world });
      const here = (on ?? []).filter((id) => this.installed(instance, 'modules', id));
      Object.assign(playset, { name: this.#freeName(name ?? info.title), modules: Object.fromEntries(here.map((id) => [id, null])) });
      instance.playsets[world] = playset.id;
      if (on) instance.applied[world] = { on, missing: [] };
    } else playset.name = this.#freeName(name);
    this.data.playsets.push(playset);
    await this.manager.saved();
    return playset.id;
  }

  async rename(id, name) {
    const clean = String(name ?? '').trim().slice(0, 80);
    if (!clean) throw new Error('Give the playset a name.');
    this.playset(id).name = clean;
    await this.manager.saved();
  }

  async remove(id) {
    this.data.playsets = this.data.playsets.filter((p) => p.id !== id);
    for (const i of this.data.instances) for (const w of Object.keys(i.playsets)) if (i.playsets[w] === id) { delete i.playsets[w]; delete i.applied[w]; }
    await this.manager.saved();
  }

  /** Add modules, with the ones they need. */
  async add(id, wanted) {
    const { modules } = this.playset(id);
    const queue = [...wanted];
    for (let next = queue.shift(); next; next = queue.shift()) {
      if (next in modules) continue;
      modules[next] = null;
      queue.push(...this.#requires(next));
    }
    await this.manager.saved();
  }

  #requires(id) {
    const all = this.data.instances.map((i) => this.installed(i, 'modules', id)).filter(Boolean);
    return all.sort((a, b) => compareVersions(b.version, a.version))[0]?.requires ?? [];
  }

  async take(id, module) { delete this.playset(id).modules[module]; await this.manager.saved(); }

  /** Hold a module at one version wherever this playset is used, or let go of it again. */
  async pin(id, module, version) {
    const { modules } = this.playset(id);
    if (module in modules) modules[module] = version || null;
    await this.manager.saved();
  }

  /** Choose the playset for the world an instance has selected. */
  async assign(instanceId, playsetId) {
    const instance = this.manager.instance(instanceId);
    if (this.manager.runner.status(instanceId) !== 'stopped') throw new Error(`Stop ${instance.name} before changing its playset.`);
    if (!instance.world) throw new Error('Choose a world first.');
    if (playsetId) instance.playsets[instance.world] = this.playset(playsetId).id;
    else delete instance.playsets[instance.world];
    delete instance.applied[instance.world];
    await this.manager.saved();
  }

  // Finding and placing versions

  async #copies(kind, id) {
    const kept = (await this.library.list(kind)).filter((c) => c.id === id)
      .map((c) => ({ ...foundry.describe(id, c.json), dir: c.dir, how: 'copy' }));
    const used = this.data.instances.flatMap((i) => {
      const m = this.installed(i, kind, id);
      return m ? [{ ...m, dir: path.join(i.dataPath, 'Data', kind, id), how: m.own ? 'link' : 'copy', from: i }] : [];
    });
    return [...kept, ...used];
  }

  /** Where to get a version, or the newest that runs on `on` when none is named. Null when there is none. */
  async #source(kind, id, { version, on, except }) {
    const ready = (await this.#copies(kind, id)).filter((c) => c.from !== except);
    const usable = [];
    for (const c of ready) {
      if (version ? !sameVersion(c.version, version) : !fits(c, on)) continue;
      // Compendiums cannot be copied while a Foundry has them open. A linked folder is not copied.
      if (c.from && c.how === 'copy' && (this.manager.runner.status(c.from.id) !== 'stopped' || (await this.manager.locked(c.from)))) continue;
      usable.push(c);
    }
    usable.sort((a, b) => (b.how === 'link') - (a.how === 'link') || compareVersions(b.version, a.version));
    if (usable[0]) return usable[0];
    const listed = () => (version ? this.catalog.versions(id).find((e) => sameVersion(e.version, version)) : this.catalog.best(id, on));
    let entry = listed();
    if (!entry) { await this.catalog.page(id).catch(() => {}); entry = listed(); }
    if (!entry || entry.protected) return null;
    if (!entry.download) {
      const full = entry.manifest ? await this.catalog.manifest(id, entry.manifest).catch(() => null) : null;
      if (!full?.download || full.protected || !sameVersion(full.version, entry.version)) return null;
      entry = { ...entry, download: full.download };
    }
    return { ...entry, how: 'download' };
  }

  /** Put one version in each of `instances`. */
  async #put(kind, id, source, instances, onText = () => {}) {
    let { dir, how } = source;
    let clear = async () => {};
    const title = this.title(kind, id);
    if (how === 'download') {
      onText(`Downloading ${title}`);
      ({ dir, clear } = await this.library.fetch({ kind, id, version: source.version, download: source.download, get: this.get, onPercent: (p) => onText(`Downloading ${title}, ${p}%`) }));
    }
    try {
      for (const [n, instance] of instances.entries()) {
        const last = how === 'download' && n === instances.length - 1;
        await this.library.place({ kind, id, dataPath: instance.dataPath, source: dir, how: how === 'link' ? 'link' : last ? 'move' : 'copy' });
        await this.manager.scan(instance);
      }
    } finally { await clear(); }
  }

  /** The version this instance should have of a module, or null when any will do. */
  #wanted(instance, module, playset) {
    const on = this.manager.version(instance.versionId)?.version;
    const runs = (v) => {
      const have = this.installed(instance, 'modules', module);
      const about = this.catalog.versions(module).find((e) => sameVersion(e.version, v)) ?? (have && sameVersion(have.version, v) ? have : null);
      return !about || fits(about, on);
    };
    return [instance.versions[module], playset?.modules[module]].find((v) => v && runs(v)) ?? null;
  }

  /**
   * Get a world ready for its playset: every module in place at the right version, and only those on.
   * Returns what has to be asked first, or null once done.
   */
  async apply({ instance, world, version, node, agreed = false, changes = null }) {
    const playset = this.playsetFor(instance, world.id);
    if (!playset) return null;
    const { main, dataPath } = await this.#tools(instance);
    const text = (t) => this.manager.job(instance.id, t);
    const last = instance.applied[world.id] ?? null;
    const now = await modulesOn({ node, main, dataPath, world: world.id });

    if (now && last) {
      const known = (id) => this.installed(instance, 'modules', id);
      const added = now.filter((id) => !last.on.includes(id) && !(id in playset.modules) && known(id));
      const removed = last.on.filter((id) => !now.includes(id) && id in playset.modules && known(id));
      if (added.length || removed.length) {
        const names = (ids) => ids.map((id) => this.title('modules', id));
        if (!changes) return { name: playset.name, added: names(added), removed: names(removed) };
        if (changes === 'keep') {
          for (const id of added) playset.modules[id] = null;
          for (const id of removed) delete playset.modules[id];
          await this.manager.store.save();
        }
      }
    }

    const get = [];
    const missing = [];
    text('Checking modules');
    for (const id of Object.keys(playset.modules)) {
      const have = this.installed(instance, 'modules', id);
      const want = this.#wanted(instance, id, playset);
      const right = have && (want ? sameVersion(have.version, want) : fits(have, version.version));
      if (right || have?.own || have?.protected) { if (!fits(have, version.version)) missing.push(id); continue; }
      const source = await this.#source('modules', id, { version: want, on: version.version, except: instance });
      if (source) get.push([id, source]); else missing.push(id);
    }
    const off = last || !now ? [] : now.filter((id) => !(id in playset.modules) && this.installed(instance, 'modules', id));
    if (!agreed && (off.length || missing.some((id) => !last?.missing.includes(id)))) {
      const names = (ids) => ids.map((id) => this.title('modules', id));
      return { name: playset.name, world: world.title, on: Object.keys(playset.modules).length - missing.length, off: names(off), missing: names(missing) };
    }

    for (const [id, source] of get) await this.#put('modules', id, source, [instance], text);
    const on = Object.keys(playset.modules).filter((id) => { const m = this.installed(instance, 'modules', id); return m && fits(m, version.version); });
    if (now && !sameSet(on, now)) {
      text('Turning on modules');
      await setModulesOn({ node, main, dataPath, world: world.id, on, backups: path.join(this.manager.dir('Backups'), instance.id) });
    }
    if (now) instance.applied[world.id] = { on, missing };
    await this.manager.store.save();
    return null;
  }

  // Versions and updates

  /** Every version there is of a package, with whether a copy is on this computer. */
  async versions(kind, id) {
    let failed = false;
    await this.catalog.page(id).catch(() => { failed = true; });
    const copies = await this.#copies(kind, id);
    const inUse = [...this.#generations()];
    const reach = (e) => ({ version: e.version, min: e.min, max: e.max, verified: e.verified, runs: inUse.filter(([, v]) => fits(e, v.version)).map(([g]) => g) });
    const list = this.catalog.versions(id).map((e) => ({ ...reach(e), protected: !!e.protected, here: copies.some((c) => sameVersion(c.version, e.version)) }));
    for (const c of copies) if (!list.some((e) => sameVersion(e.version, c.version))) list.push({ ...reach(c), protected: c.protected, here: true });
    this.manager.emit('change');
    return { failed, list: list.sort((a, b) => compareVersions(b.version, a.version)) };
  }

  /** Download a version without using it yet. */
  async keep(kind, id, version) {
    if (!KINDS.includes(kind)) throw new Error('Unknown package.');
    await this.#busy(async (text) => {
      const source = await this.#source(kind, id, { version });
      if (!source) throw new Error(`${this.title(kind, id)} ${version} cannot be downloaded here.`);
      if (source.how !== 'download') return;
      const { dir, clear } = await this.library.fetch({ kind, id, version, download: source.download, get: this.get, onPercent: (p) => text(`Downloading ${this.title(kind, id)}, ${p}%`) });
      try { await this.library.keep(kind, id, dir); } finally { await clear(); }
    });
  }

  async #busy(fn) {
    if (this.working) throw new Error('Wait for the update that is running to finish.');
    const text = (t) => { this.working = t; this.manager.emit('change'); };
    text('Working');
    try { return await fn(text); } finally { this.working = null; this.manager.emit('change'); }
  }

  /** Use one version of a module in one instance, whatever its playset says. No version goes back to the playset's. */
  async setVersion(instanceId, module, version) {
    const instance = this.manager.instance(instanceId);
    const playset = this.playsetFor(instance);
    if (!version) { delete instance.versions[module]; await this.manager.saved(); }
    const want = version || this.#wanted(instance, module, playset);
    if (want) await this.update([{ kind: 'modules', id: module, version: want, instances: [instanceId] }]);
    if (!version) return;
    const newest = this.catalog.best(module, this.manager.version(instance.versionId).version);
    const held = playset?.modules[module];
    if (held ? sameVersion(held, version) : newest && sameVersion(newest.version, version)) delete instance.versions[module];
    else instance.versions[module] = version;
    await this.manager.saved();
  }

  /** Put versions in place now. Worlds are backed up before their game system changes. */
  async update(list) {
    const failed = new Set();
    const blocked = new Map();
    const free = async (instance) => {
      if (!blocked.has(instance)) blocked.set(instance, await this.manager.notInUse(instance, 'updating it').then(() => null, (err) => err));
      if (blocked.get(instance)) throw blocked.get(instance);
      if (this.manager.jobs.has(instance.id)) throw new Error(`${instance.name} is busy.`);
    };
    await this.#busy(async (text) => {
      for (const { kind, id, version, instances: ids } of list) {
        if (!KINDS.includes(kind)) throw new Error('Unknown package.');
        const title = this.title(kind, id);
        const claimed = [];
        for (const instance of ids.map((i) => this.manager.instance(i))) {
          const have = this.installed(instance, kind, id);
          if (have && sameVersion(have.version, version)) continue;
          try {
            await free(instance);
            if (have?.own) throw new Error(`${title} in ${instance.name} is a folder you develop in, so it is left alone.`);
            if (have?.protected) throw new Error(`${title} can only be updated inside Foundry.`);
            if (kind === 'systems' && have && compareVersions(version, have.version) < 0) throw new Error(`Worlds saved with ${title} ${have.version} cannot go back to ${version}.`);
            this.manager.job(instance.id, `Updating ${title}`);
            claimed.push(instance);
          } catch (err) { failed.add(err.message); }
        }
        if (!claimed.length) continue;
        try {
          text(`Updating ${title}`);
          const source = await this.#source(kind, id, { version });
          if (!source) throw new Error('It could not be downloaded.');
          if (kind === 'systems') await this.#backUp(id, claimed, text);
          await this.#put(kind, id, source, claimed, text);
          for (const i of claimed) if (i.versions[id]) i.versions[id] = version;
        } catch (err) { failed.add(`${title} ${version}: ${err.message}`); } finally { for (const i of claimed) this.manager.job(i.id, null); }
      }
      await this.manager.saved();
    });
    if (failed.size) throw new Error(failed.size === 1 ? [...failed][0] : `Some updates were left out.\n${[...failed].join('\n')}`);
  }

  async #backUp(system, instances, text) {
    const all = instances.flatMap((instance) => this.manager.scans.get(instance.id).worlds.filter((w) => w.system === system).map((world) => ({ instance, world })));
    for (const [n, { instance, world }] of all.entries()) {
      text(`Backing up worlds, ${n + 1} of ${all.length}`);
      await foundry.backUpWorld({ dataPath: instance.dataPath, worldId: world.id, backups: path.join(this.manager.dir('Backups'), instance.id) });
    }
  }

  #packages() {
    const all = new Map();
    for (const instance of this.data.instances) {
      const on = this.manager.version(instance.versionId);
      for (const kind of KINDS) for (const m of this.manager.scans.get(instance.id)?.[kind] ?? []) {
        const entry = all.get(m.id) ?? { kind, id: m.id, title: m.title, version: m.version, manifest: m.manifest, uses: [] };
        if (compareVersions(m.version, entry.version) > 0) Object.assign(entry, { version: m.version, manifest: m.manifest ?? entry.manifest });
        entry.uses.push({ instance, on, m });
        all.set(m.id, entry);
      }
    }
    return [...all.values()].sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Look for new versions of everything installed. */
  async check({ again = false } = {}) {
    if (this.checking) return;
    this.checking = { done: 0, total: 0 };
    this.manager.emit('change');
    try {
      const items = this.#packages().filter((p) => p.uses.some((u) => !u.m.own))
        .map((p) => ({ id: p.id, version: p.version, manifest: p.manifest, foundry: [...new Set(p.uses.map((u) => u.on?.version).filter(Boolean))] }));
      await this.catalog.check(items, {
        maxAge: again ? 60000 : undefined,
        onStep: (done, total) => { this.checking = { done, total }; this.manager.emit('change'); }
      });
      this.data.checked = Date.now();
      await this.manager.store.save();
    } finally { this.checking = null; this.manager.emit('change'); }
  }

  /** The newest Foundry in use of each generation. */
  #generations() {
    const newest = new Map();
    for (const i of this.data.instances) {
      const v = this.manager.version(i.versionId);
      if (v && v.build > (newest.get(v.generation)?.build ?? 0)) newest.set(v.generation, v);
    }
    return newest;
  }

  view() {
    const generations = this.#generations();
    const about = (entry, on) => entry && { version: entry.version, verified: isVerified(entry, on) ? null : entry.verified ?? '', protected: !!entry.protected };
    return {
      playsets: this.data.playsets,
      checking: this.checking,
      checked: this.data.checked ?? null,
      working: this.working,
      packages: this.#packages().map((p) => ({
        kind: p.kind, id: p.id, title: p.title,
        best: Object.fromEntries([...generations].map(([g, v]) => [g, about(this.catalog.best(p.id, v.version), v.version) ?? null])),
        seen: !!this.catalog.data[p.id]?.checked,
        uses: p.uses.map(({ instance, on, m }) => {
          const best = on && !m.own ? this.catalog.best(p.id, on.version) : null;
          const newer = best && compareVersions(best.version, m.version) > 0 ? about({ ...best, protected: best.protected || m.protected }, on.version) : null;
          const playset = this.playsetFor(instance);
          return { instance: instance.id, version: m.version, own: m.own, update: newer, held: p.kind === 'modules' && !!(instance.versions[p.id] ?? playset?.modules[p.id]) };
        })
      }))
    };
  }
}
