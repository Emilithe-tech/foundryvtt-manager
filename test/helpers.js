import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClassicLevel } from 'classic-level';

const PACKAGES = fileURLToPath(new URL('../node_modules', import.meta.url));

const MAIN = `
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const arg = (n) => process.argv.find((a) => a.startsWith('--' + n + '='))?.slice(n.length + 3);
const data = arg('dataPath');
fs.writeFileSync(path.join(data, 'args.json'), JSON.stringify(process.argv.slice(2)));
if (fs.existsSync(path.join(data, 'fail'))) { console.error('Licence problem'); process.exit(1); }
const lock = path.join(data, 'Config', 'options.json.lock');
if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 10000) { console.error('Foundry VTT cannot start in this directory which is already locked by another process.'); process.exit(1); }
fs.mkdirSync(lock, { recursive: true });
fs.utimesSync(lock, new Date(), new Date());
setInterval(() => fs.utimesSync(lock, new Date(), new Date()), 1000).unref();
process.on('exit', () => fs.rmSync(lock, { recursive: true, force: true }));
fs.writeFileSync(path.join(data, 'pid'), String(process.pid));
const s = http.createServer((q, r) => r.end(JSON.stringify({ active: true, world: arg('world') }))).listen(Number(arg('port')));
process.on('SIGTERM', () => {
  if (fs.existsSync(path.join(data, 'hang'))) return; fs.writeFileSync(path.join(data, 'clean'), ''); s.close(); process.exit(0); });
`;

export const temp = (t) => fs.mkdtemp(path.join(os.tmpdir(), 'fvm-test-')).then((dir) => {
  t?.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
});

export async function put(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
}

const crc = (buf) => {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
};

/** A zip of { name: text }, stored without compression. */
export function zipOf(files) {
  const [body, index] = [[], []];
  let at = 0;
  for (const [name, value] of Object.entries(files)) {
    const [n, d] = [Buffer.from(name), Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))];
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0); head.writeUInt32LE(crc(d), 10); head.writeUInt32LE(d.length, 14); head.writeUInt32LE(d.length, 18); head.writeUInt16LE(n.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, place, n);
    body.push(Buffer.from('PK\x03\x04', 'latin1'), head, n, d);
    at += 30 + n.length + d.length;
  }
  const list = Buffer.concat(index);
  const end = Buffer.alloc(22);
  const count = Object.keys(files).length;
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, list, end]);
}

/** Stands in for foundryvtt.com and GitHub: { id: { type, versions: [{ version, min, max, verified }] } }. */
export function packageSite(packages) {
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    const { hostname, pathname } = new URL(url);
    const [, a, b, c] = pathname.split('/');
    if (hostname === 'foundryvtt.com') {
      const pack = packages[b];
      if (!pack || pack.unlisted) return new Response('', { status: 404 });
      return new Response(pack.versions.map((v) => `<li class="package-version article"><h4 class="package-title">Version ${v.version}</h4>
        <span class="tag fromver">Foundry Version ${v.min ?? '10'}${v.max ? ` - ${v.max}` : '+'} (Verified ${v.verified ?? v.min ?? '10'})</span>
        <a href="https://files.test/${b}/${v.version}/manifest" target="_blank" title="Manifest Installation URL">x</a></li>`).join(''));
    }
    const pack = packages[a];
    const v = b === 'latest' ? pack?.versions[0] : pack?.versions.find((x) => x.version === b);
    if (!v) return new Response('', { status: 404 });
    const manifest = { id: a, title: pack.title ?? a, version: v.version, compatibility: { minimum: v.min ?? '10', maximum: v.max, verified: v.verified ?? v.min }, manifest: `https://files.test/${a}/latest/manifest`, download: `https://files.test/${a}/${v.version}/zip`, relationships: { requires: (pack.requires ?? []).map((id) => ({ id, type: 'module' })) }, ...v.extra };
    if (c !== 'zip') return Response.json(manifest);
    return new Response(zipOf({ [`${pack.top ?? ''}${pack.type ?? 'module'}.json`]: { ...manifest, ...v.wrong }, [`${pack.top ?? ''}main.js`]: `// ${v.version}` }));
  };
  return Object.assign(get, { asked });
}

const settings = (dir, world) => path.join(dir, 'Data/worlds', world, 'data/settings');

/** Give a world the settings Foundry would save, with these modules on. */
export async function worldSettings(dir, world, on, off = []) {
  const db = new ClassicLevel(settings(dir, world), { valueEncoding: 'json' });
  await db.put('!settings!aaaaaaaaaaaaaaaa', { key: 'core.time', value: '5', _id: 'aaaaaaaaaaaaaaaa', user: null });
  await db.put('!settings!bbbbbbbbbbbbbbbb', { key: 'core.moduleConfiguration', value: JSON.stringify(Object.fromEntries([...on.map((m) => [m, true]), ...off.map((m) => [m, false])])), _id: 'bbbbbbbbbbbbbbbb', user: null, _stats: { coreVersion: '14.371' } });
  await db.close();
}

export async function readSettings(dir, world) {
  const db = new ClassicLevel(settings(dir, world), { valueEncoding: 'json' });
  const all = Object.fromEntries((await db.values().all()).map((d) => [d.key, d]));
  await db.close();
  return all;
}

/** A stand-in Foundry program that takes the same flags and answers on its port. */
export async function fakeInstall(dir, generation, build, sub = '') {
  await put(path.join(dir, sub, 'package.json'), { name: 'foundryvtt', release: { generation, build } });
  await put(path.join(dir, sub, 'main.js'), MAIN);
  // Foundry ships the database library the app reads worlds with.
  await fs.symlink(PACKAGES, path.join(dir, sub, 'node_modules'), 'junction');
  return dir;
}

export async function fakeData(dir, worlds, modules = 2) {
  await put(path.join(dir, 'Config', 'options.json'), { port: 30000 });
  for (const [id, title, system, core, extra] of worlds) {
    await put(path.join(dir, 'Data/worlds', id, 'world.json'), { id, title, system, coreVersion: core, ...extra });
    await put(path.join(dir, 'Data/worlds', id, 'data/actors/CURRENT'), 'MANIFEST-000001');
    await put(path.join(dir, 'Data/systems', system, 'system.json'), { id: system, title: { pf2e: 'Pathfinder 2e', dnd5e: 'D&D 5e' }[system] ?? system });
  }
  for (let n = 1; n <= modules; n++) await put(path.join(dir, 'Data/modules', `mod-${n}`, 'module.json'), { id: `mod-${n}`, title: `Module ${n}`, version: `1.0.${n}` });
  return dir;
}
