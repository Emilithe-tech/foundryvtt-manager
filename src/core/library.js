import fs, { createWriteStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { copyFolder, isZip, move, unzip } from './files.js';
import { readJson } from './foundry.js';
import { sameVersion } from './packages.js';

const { promises: fsp } = fs;
export const MANIFEST = { modules: 'module.json', systems: 'system.json' };
const safe = (v) => String(v).replace(/[^\w.+-]/g, '_') || 'unknown';
const isDir = (p) => fsp.stat(p).then((s) => s.isDirectory(), () => false);

/** Rename, or copy and delete when the target is on another disk. */
async function relocate(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try { await move(from, to); } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await copyFolder(from, to);
    await fsp.rm(from, { recursive: true, force: true });
  }
}

// Foundry rewrites these each time it opens a compendium, whether or not anything in it changed.
const HOUSEKEEPING = /^(LOG(\.old)?|LOCK|CURRENT|MANIFEST-\d+)$/;

async function listing(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && !HOUSEKEEPING.test(e.name)) { const p = path.join(e.parentPath, e.name); out.push(`${path.relative(dir, p)}:${(await fsp.stat(p)).size}`); }
  }
  return out.sort().join('\n');
}

/** Versions of modules and systems that no instance has in place, kept so they can be used again. */
export class Library {
  constructor(root) { this.root = root; }
  dir(kind, id, version) { return path.join(this.root, kind, safe(id), safe(version)); }

  async list(kind) {
    const out = [];
    for (const id of await fsp.readdir(path.join(this.root, kind)).catch(() => [])) {
      for (const v of await fsp.readdir(path.join(this.root, kind, id)).catch(() => [])) {
        const dir = path.join(this.root, kind, id, v);
        const json = await readJson(path.join(dir, MANIFEST[kind]));
        if (json) out.push({ id: String(json.id ?? json.name ?? id), dir, json });
      }
    }
    return out;
  }

  /** Keep a folder taken out of an instance. Nothing already kept is overwritten. */
  async keep(kind, id, dir) {
    if ((await fsp.lstat(dir)).isSymbolicLink()) { await fsp.unlink(dir); return; }
    const json = await readJson(path.join(dir, MANIFEST[kind]));
    const target = this.dir(kind, id, json?.version ?? 'unknown');
    if (!(await isDir(target))) { await relocate(dir, target); return; }
    if ((await listing(dir)) === (await listing(target))) { await fsp.rm(dir, { recursive: true, force: true }); return; }
    await relocate(dir, path.join(this.root, 'Changed', `${safe(id)}-${safe(json?.version)}-${Date.now()}`));
  }

  /** Download a package and unpack it. Returns the folder that holds its manifest and a way to clear up. */
  async fetch({ kind, id, version, download, get = fetch, onPercent = () => {} }) {
    await fsp.mkdir(this.root, { recursive: true });
    const work = await fsp.mkdtemp(path.join(this.root, '.new-'));
    const clear = () => fsp.rm(work, { recursive: true, force: true });
    try {
      const res = await get(download);
      if (!res.ok || !res.body) throw new Error(`${new URL(download).host} answered ${res.status}`);
      const size = Number(res.headers.get('content-length')) || 0;
      let had = 0;
      const zip = path.join(work, 'package.zip');
      await pipeline(Readable.fromWeb(res.body), async function* count(chunks) {
        for await (const c of chunks) { had += c.length; if (size) onPercent(Math.floor((had / size) * 100)); yield c; }
      }, createWriteStream(zip));
      if (!(await isZip(zip))) throw new Error('The download is not a zip.');
      const out = path.join(work, 'files');
      await fsp.mkdir(out);
      await unzip(zip, out);
      const tops = [out, ...(await fsp.readdir(out, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => path.join(out, e.name))];
      for (const dir of tops) {
        const json = await readJson(path.join(dir, MANIFEST[kind]));
        if (!json) continue;
        if ((json.id ?? json.name) !== id) throw new Error(`The download holds ${json.id ?? json.name}, not ${id}.`);
        if (version && !sameVersion(json.version, version)) throw new Error(`The download is version ${json.version}, not ${version}.`);
        return { dir, clear };
      }
      throw new Error(`The download has no ${MANIFEST[kind]}.`);
    } catch (err) { await clear(); throw err; }
  }

  /**
   * Put `source` in place of whatever version an instance has, keeping the old one in the library.
   * `how` is move, copy or link. If anything fails the old version goes back.
   */
  async place({ kind, id, dataPath, source, how }) {
    const target = path.join(dataPath, 'Data', kind, id);
    const work = path.join(dataPath, '.fvm');
    await fsp.mkdir(work, { recursive: true });
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const next = path.join(work, `${safe(id)}-new-${Date.now()}`);
    const old = path.join(work, `${safe(id)}-old-${Date.now()}`);
    try {
      if (how === 'link') await fsp.symlink(source, next, 'junction');
      else if (how === 'move') await relocate(source, next);
      else await copyFolder(source, next);
      const had = await fsp.lstat(target).then(() => true, () => false);
      if (had) {
        const json = await readJson(path.join(next, MANIFEST[kind]));
        const kept = path.join(target, 'storage');
        if (how !== 'link' && json?.persistentStorage && (await isDir(kept))) await fsp.cp(kept, path.join(next, 'storage'), { recursive: true, force: true });
        await move(target, old);
      }
      try { await move(next, target); } catch (err) { if (had) await move(old, target); throw err; }
      if (had) await this.keep(kind, id, old);
    } finally {
      const link = await fsp.lstat(next).then((s) => s.isSymbolicLink(), () => false);
      if (link) await fsp.unlink(next); else await fsp.rm(next, { recursive: true, force: true });
      await fsp.rmdir(work).catch(() => {});
    }
  }
}
