import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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

/** A stand-in Foundry program that takes the same flags and answers on its port. */
export async function fakeInstall(dir, generation, build, sub = '') {
  await put(path.join(dir, sub, 'package.json'), { name: 'foundryvtt', release: { generation, build } });
  await put(path.join(dir, sub, 'main.js'), MAIN);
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
