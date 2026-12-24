import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { unzip } from '../src/core/files.js';
import * as foundry from '../src/core/foundry.js';
import { foundryStatus, isLocked } from '../src/core/lock.js';
import { Manager } from '../src/core/manager.js';
import { nodeMajorFor, removeOldNode, shippedNode } from '../src/core/node-runtime.js';
import { downloadUrl, installZip, parseReleases } from '../src/core/releases.js';
import { Runner } from '../src/core/runner.js';
import { Store } from '../src/core/store.js';
import { pickBuild } from '../tools/get-node.js';
import { fakeData, fakeInstall, put, temp } from './helpers.js';

const exists = (p) => fs.access(p).then(() => true, () => false);

async function setup(t) {
  const dir = await temp();
  const runner = new Runner({ startTimeout: 8000, stopTimeout: 4000 });
  t.after(async () => { await runner.stopAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const store = await Store.open(path.join(dir, 'home/manager.json'));
  const m = new Manager({ store, runner, defaultRoot: path.join(dir, 'home'), node: async () => process.execPath });
  const v13 = await m.addVersion(await fakeInstall(path.join(dir, 'f13'), 13, 351));
  const v14 = await m.addVersion(await fakeInstall(path.join(dir, 'f14'), 14, 371));
  const data = await fakeData(path.join(dir, 'data'), [['otari', 'Troubles in Otari', 'pf2e', '13.351'], ['nether', 'Nethergard', 'dnd5e', '14.371']]);
  const port = await m.nextPort();
  const main = await m.createInstance({ source: 'folder', folder: data, name: 'Main', versionId: v13.id, port, who: 'me' });
  return { dir, m, runner, v13, v14, data, main };
}

test('finds a program in each installer layout', async (t) => {
  const dir = await temp(t);
  for (const [n, sub] of ['', 'resources/app', 'Contents/Resources/app'].entries()) {
    const found = await foundry.inspectInstall(await fakeInstall(path.join(dir, String(n)), 14, 371, sub));
    assert.equal(found.version, '14.371');
  }
  assert.equal(await foundry.inspectInstall(dir), null);
});

test('only moves worlds forward', () => {
  assert.equal(foundry.worldFit({ core: '13.351' }, '14.371'), 'upgrade');
  assert.equal(foundry.worldFit({ core: '14.371' }, '13.351'), 'blocked');
  assert.equal(foundry.worldFit({ core: '14.360' }, '14.371'), 'ok');
});

test('a background picture cannot point outside the data folder', async (t) => {
  const dir = await temp(t);
  await put(path.join(dir, 'secret.png'), 'x');
  await put(path.join(dir, 'Data/worlds/a b/bg.webp'), 'x');
  assert.equal(await foundry.worldPicture(dir, { background: '../secret.png' }), null);
  assert.ok(await foundry.worldPicture(dir, { background: 'worlds/a%20b/bg.webp' }));
});

test('runs two versions at once and stops them cleanly', async (t) => {
  const { m, runner, v14, data, main, dir } = await setup(t);
  await m.updateInstance(main.id, { world: 'otari' });
  const second = await m.createInstance({ source: 'empty', name: 'Second', versionId: v14.id, port: await m.nextPort(), who: 'me' });
  const [a, b] = await Promise.all([m.play(main.id), m.play(second.id)]);
  assert.equal(await (await fetch(a.url)).text(), JSON.stringify({ active: true, world: 'otari' }));
  assert.equal(await (await fetch(b.url)).text(), JSON.stringify({ active: true }));
  const args = JSON.parse(await fs.readFile(path.join(data, 'args.json'), 'utf8'));
  assert.ok(args.includes('--world=otari') && args.includes('--noupnp') && args.includes(`--dataPath=${data}`));
  await assert.rejects(m.updateInstance(main.id, { name: 'x' }), /Stop Main/);
  await m.stop(main.id);
  assert.ok(await exists(path.join(data, 'clean')));
  assert.equal(runner.status(second.id), 'running');
  await m.stop(second.id);
  assert.ok(await exists(path.join(dir, 'home/Instances/second/clean')));
});

/** Start the stand-in Foundry by itself, as the desktop program would. */
async function outside(t, main, data, port, world) {
  await put(path.join(data, 'Config/options.json'), { port });
  const child = spawn(process.execPath, [main, `--dataPath=${data}`, `--port=${port}`, `--world=${world}`], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  for (let n = 0; n < 50 && !(await foundryStatus(`http://localhost:${port}/`)); n++) await new Promise((r) => setTimeout(r, 100));
  return child;
}

test('a folder that is open in another Foundry is left alone', async (t) => {
  const { m, v14, data, main } = await setup(t);
  await m.updateInstance(main.id, { world: 'otari' });
  const other = await outside(t, v14.main, data, 30090, 'nether');
  const { elsewhere } = await m.play(main.id);
  assert.equal(elsewhere.url, 'http://localhost:30090/');
  assert.equal(elsewhere.world, 'Nethergard');
  assert.equal(m.view().instances[0].status, 'stopped');
  await assert.rejects(m.createInstance({ source: 'copy', from: main.id, world: 'otari', name: 'Copy', versionId: v14.id, port: 30091, who: 'me' }), /open in another Foundry/);

  // It answers on a port the options do not name.
  await put(path.join(data, 'Config/options.json'), { port: 30092 });
  await assert.rejects(m.play(main.id), /Close it, then press Play again/);

  // Killed without cleaning up: the lock stays for a while, then play goes ahead.
  other.kill('SIGKILL');
  await new Promise((r) => other.once('close', r));
  assert.ok(await isLocked(data));
  assert.ok((await m.play(main.id, { upgrade: true })).url);
  await m.stop(main.id);
  assert.equal(await exists(path.join(data, 'Config/options.json.lock')), false);
});

test('stopping leaves no process or lock, even when Foundry hangs', async (t) => {
  const { m, data, main } = await setup(t);
  await m.updateInstance(main.id, { world: 'otari' });
  const alive = async () => { const pid = Number(await fs.readFile(path.join(data, 'pid'), 'utf8')); try { process.kill(pid, 0); return true; } catch { return false; } };
  await m.play(main.id, { upgrade: true });
  assert.ok(await alive());
  await m.stop(main.id);
  assert.deepEqual([await alive(), await isLocked(data)], [false, false]);

  await put(path.join(data, 'hang'), '');
  await m.play(main.id, { upgrade: true });
  await m.stop(main.id);
  assert.equal(await alive(), false);
});

test('Foundry closes when the manager dies', async (t) => {
  const { v14, data } = await setup(t);
  for (const hang of [false, true]) {
    if (hang) await put(path.join(data, 'hang'), '');
    const code = `import { Runner } from ${JSON.stringify(new URL('../src/core/runner.js', import.meta.url).href)};
      await new Runner().start({ id: 'a', node: process.execPath, main: ${JSON.stringify(v14.main)}, dataPath: ${JSON.stringify(data)}, port: 30095 });
      console.log('up');`;
    const parent = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((r) => parent.stdout.once('data', r));
    parent.kill('SIGKILL');
    for (let n = 0; n < 130 && await foundryStatus('http://localhost:30095/'); n++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await foundryStatus('http://localhost:30095/'), null);
    // Windows ends Foundry together with the manager, so there the lock is left to run out.
    for (let n = 0; n < 130 && await isLocked(data); n++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await isLocked(data), false);
  }
});

test('asks before a one-way update, and backs the world up first', async (t) => {
  const { m, v14, main, dir } = await setup(t);
  await m.updateInstance(main.id, { versionId: v14.id, world: 'otari' });
  const asked = await m.play(main.id);
  assert.equal(asked.confirm.world, 'Troubles in Otari');
  assert.equal(m.runner.status(main.id), 'stopped');
  await m.play(main.id, { upgrade: true });
  const [backup] = await fs.readdir(path.join(dir, 'home/Backups', main.id));
  assert.ok(await exists(path.join(dir, 'home/Backups', main.id, backup, 'data/actors/CURRENT')));
});

test('refuses to open a newer world in an older version', async (t) => {
  const { m, main } = await setup(t);
  await m.updateInstance(main.id, { world: 'nether' });
  await assert.rejects(m.play(main.id), /cannot be opened/);
});

test('copies a world with its system and leaves the original alone', async (t) => {
  const { m, v13, v14, main, data, dir } = await setup(t);
  const before = await fs.readFile(path.join(data, 'Data/worlds/otari/world.json'), 'utf8');
  const copy = await m.createInstance({ source: 'copy', from: main.id, world: 'otari', modules: true, name: 'Otari', versionId: v14.id, port: await m.nextPort(), who: 'me' });
  for (const p of ['worlds/otari/data/actors/CURRENT', 'systems/pf2e/system.json', 'modules/mod-2/module.json']) assert.ok(await exists(path.join(copy.dataPath, 'Data', p)));
  assert.equal(await exists(path.join(copy.dataPath, 'Data/worlds/nether')), false);
  assert.equal(await fs.readFile(path.join(data, 'Data/worlds/otari/world.json'), 'utf8'), before);
  await assert.rejects(m.createInstance({ source: 'copy', from: main.id, world: 'nether', name: 'Old', versionId: v13.id, port: await m.nextPort(), who: 'me' }), /older version/);
  assert.equal(await exists(path.join(dir, 'home/Instances/old')), false);
});

test('only one instance is open to players at a time', async (t) => {
  const { m, v14, main } = await setup(t);
  await m.updateInstance(main.id, { world: 'otari', who: 'players' });
  const two = await m.createInstance({ source: 'empty', name: 'Two', versionId: v14.id, port: await m.nextPort(), who: 'players' });
  await m.play(main.id);
  await assert.rejects(m.play(two.id), /open to players/);
});

test('reports why a start failed and a port that is taken', async (t) => {
  const { m, main, data } = await setup(t);
  await m.updateInstance(main.id, { world: 'otari' });
  const server = net.createServer().listen(main.port);
  await new Promise((r) => server.once('listening', r));
  await assert.rejects(m.play(main.id), /in use/);
  await new Promise((r) => server.close(r));
  await put(path.join(data, 'fail'), '');
  await assert.rejects(m.play(main.id), /Licence problem/);
  assert.equal(m.runner.status(main.id), 'stopped');
});

test('removing an instance keeps its files', async (t) => {
  const { m, main, data, v13 } = await setup(t);
  await assert.rejects(m.removeVersion(v13.id), /Main uses/);
  await m.removeInstance(main.id);
  assert.ok(await exists(path.join(data, 'Data/worlds/otari/world.json')));
  await m.removeVersion(v13.id);
  assert.ok(await exists(v13.main));
});

test('lists the data folder of the Foundry installed on this computer', async (t) => {
  const { dir, m, v14 } = await setup(t);
  const moved = await fakeData(path.join(dir, 'moved'), [['spark', 'Whispers', 'pf2e', '14.371']]);
  await put(path.join(dir, 'default/Config/options.json'), { dataPath: moved });
  const found = await foundry.findExisting({ installs: [v14.path], data: [path.join(dir, 'default')] });
  assert.deepEqual(found.data, [{ path: moved, worlds: 1 }]);
  const before = m.view().selected;
  await m.adoptLocal(found);
  await m.adoptLocal(found);
  const view = m.view();
  assert.deepEqual(view.instances.map((i) => i.name), ['Main', 'My Foundry']);
  assert.equal(view.instances[1].worlds[0].title, 'Whispers');
  assert.equal(view.instances[1].modules.length, 2);
  assert.equal(view.selected, before);
  await m.removeInstance(view.instances[1].id);
  await m.adoptLocal(found);
  assert.equal(m.view().instances.length, 1);
});

test('understands whichever folder is picked', async (t) => {
  const dir = await temp(t);
  const root = await fakeData(path.join(dir, 'FoundryVTT'), [['otari', 'Otari', 'pf2e', '14.371']]);
  await fakeData(path.join(root, 'Data'), [['stray', 'Stray', 'pf2e', '13.351']], 0);
  const app = await fakeInstall(path.join(dir, 'program'), 14, 371, 'resources/app');
  const places = { installs: [], data: [root] };
  for (const p of ['', 'Data', 'Data/worlds', 'Data/worlds/otari', 'Data/modules/mod-1', 'Data/Data', 'Data/Data/worlds/stray', 'Config', '..']) {
    assert.equal(await foundry.resolveDataFolder(path.join(root, p), places), root, p);
  }
  assert.equal(await foundry.resolveDataFolder(app, places), root);
  assert.equal(await foundry.resolveDataFolder(path.join(dir, 'program/nowhere'), places), null);
});

test('pickers and the new instance form start at the installed Foundry', async (t) => {
  const { dir, m, v14 } = await setup(t);
  const root = await fakeData(path.join(dir, 'local/FoundryVTT'), [['otari', 'Otari', 'pf2e', '14.371']]);
  await fakeInstall(path.join(dir, 'programs/Foundry'), 14, 371, 'resources/app');
  const places = { installs: [path.join(dir, 'programs/Foundry')], data: [root] };
  const at = await foundry.pickerFolders(places);
  assert.ok(at.program.startsWith(path.join(dir, 'programs/Foundry')));
  assert.equal(at.data, root);
  const none = await foundry.pickerFolders({ installs: [path.join(dir, 'programs/None')], data: [path.join(dir, 'local/None')] });
  assert.deepEqual(none, { program: path.join(dir, 'programs'), data: path.join(dir, 'local') });

  const hit = await m.suggestFolder(await foundry.findExisting(places));
  assert.deepEqual([hit.path, hit.worlds, hit.version], [root, 1, v14.id]);
  await m.createInstance({ source: 'folder', folder: root, name: 'Mine', versionId: v14.id, port: 30077, who: 'me' });
  assert.equal(await m.suggestFolder(await foundry.findExisting(places)), null);
});

test('repairs an instance linked to the inner Data folder', async (t) => {
  const { dir, m, v13, v14, main, data } = await setup(t);
  const root = await fakeData(path.join(dir, 'FoundryVTT'), [['otari', 'Otari', 'pf2e', '14.371'], ['nether', 'Nether', 'pf2e', '13.351']]);
  await fakeData(path.join(root, 'Data'), [['stray', 'Stray', 'pf2e', '13.351']], 0);
  await m.removeInstance(main.id);
  const wrong = (versionId, port) => ({ id: `w${port}`, name: 'V', versionId, port, who: 'me', dataPath: path.join(root, 'Data'), managed: false, world: null, picture: null, art: 'otari', lastPlayed: null, playsets: {}, versions: {}, applied: {} });

  m.data.instances.push(wrong(v14.id, 30050));
  await m.repairFolders();
  assert.equal(m.view().instances[0].dataPath, root);
  assert.equal(m.view().instances[0].worlds.length, 2);

  m.data.instances = [wrong(v13.id, 30051)];
  await m.scan(m.data.instances[0]);
  await m.repairFolders();
  await m.adoptLocal({ installs: [{ appPath: v14.appPath }], data: [{ path: root, worlds: 2 }] });
  const [kept, whole] = m.view().instances;
  assert.equal(kept.worlds[0].title, 'Stray');
  assert.deepEqual([whole.version, whole.worlds.length, whole.modules.length], ['14.371', 2, 2]);

  await m.addModules(kept.id, ['mod-1', 'missing']);
  assert.deepEqual(m.view().instances[0].modules.map((x) => x.id), ['mod-1']);
  assert.ok(await exists(path.join(root, 'Data/modules/mod-1/module.json')));
  assert.ok(await exists(data));
});

test('an older Foundry does not open a folder of newer worlds without a world chosen', async (t) => {
  const { m, main } = await setup(t);
  await m.updateInstance(main.id, { world: '' });
  await assert.rejects(m.play(main.id), /worlds from Foundry 14/);
});

test('installs a downloaded package and rejects other zips', async (t) => {
  const dir = await temp(t);
  const zip = async (name, build) => {
    await build(path.join(dir, name));
    const file = path.join(dir, `${name}.zip`);
    // Windows has no zip command, but its tar writes zips.
    if (process.platform === 'win32') execFileSync('C:\\Windows\\System32\\tar.exe', ['-a', '-cf', file, '.'], { cwd: path.join(dir, name) });
    else execFileSync('zip', ['-qr', file, '.'], { cwd: path.join(dir, name) });
    return path.join(dir, `${name}.zip`);
  };
  const good = await zip('good', (d) => fakeInstall(d, 14, 371));
  assert.equal((await installZip(good, path.join(dir, 'Versions'))).version, '14.371');
  const bad = await zip('bad', (d) => put(path.join(d, 'a.txt'), 'a'));
  await assert.rejects(installZip(bad, path.join(dir, 'Versions')), /not a Foundry package/);
  await put(path.join(dir, 'page.zip'), '<html>');
  await assert.rejects(installZip(path.join(dir, 'page.zip'), path.join(dir, 'Versions')), /not a zip/);
  assert.deepEqual(await fs.readdir(path.join(dir, 'Versions')), ['14.371']);
});

test('unpacks and copies links without creating any', async (t) => {
  // test/links.zip holds a file, a .bin link to it, a folder link, and a link that leaves the zip.
  const dir = await temp(t);
  await unzip(new URL('./links.zip', import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/, ''), dir);
  assert.equal(await fs.readFile(path.join(dir, 'node_modules/shared/index.js'), 'utf8'), 'shared');
  assert.ok((await fs.lstat(path.join(dir, 'node_modules/shared'))).isDirectory());
  assert.equal(await exists(path.join(dir, 'node_modules/.bin/tool')), false);
  assert.equal(await exists(path.join(dir, 'outside')), false);
});

test('reads the release list', () => {
  const html = '<li><a href="/releases/14.371">Release 14.371</a><span>Full</span> <span>Stable</span></li><li><a href="/releases/14.358"><b>14.358</b></a> Testing</li><li><a href="/releases/13.351">x</a>Stable</li>';
  assert.deepEqual(parseReleases(html).map((r) => [r.version, r.channel]), [['14.371', 'stable'], ['14.358', 'testing'], ['13.351', 'stable']]);
  assert.match(downloadUrl('14.371'), /build=371&platform=node$/);
  assert.match(downloadUrl('12.343'), /platform=linux$/);
});

test('picks the right Node for each system', () => {
  const sums = ['aa  node-v24.24.0-darwin-arm64.tar.gz', 'bb  node-v24.24.0-linux-x64-musl.tar.gz', 'cc  node-v24.24.0-linux-x64.tar.gz', 'dd  win-x64/node.exe'].join('\n');
  assert.equal(nodeMajorFor(13), 22);
  assert.equal(nodeMajorFor(14), 24);
  assert.equal(pickBuild(sums, 24, 'win32', 'x64').hash, 'dd');
  assert.equal(pickBuild(sums, 24, 'darwin', 'arm64').hash, 'aa');
  assert.equal(pickBuild(sums, 24, 'linux', 'x64').hash, 'cc');
});

test('an unreadable record is set aside, not lost', async (t) => {
  const file = path.join(await temp(t), 'manager.json');
  await put(file, '{broken');
  assert.deepEqual((await Store.open(file)).data.instances, []);
  assert.equal(await fs.readFile(`${file}.unreadable`, 'utf8'), '{broken');
});

test('uses the Node shipped with the app and clears old copies', async (t) => {
  const dir = await temp(t);
  await put(path.join(dir, 'node/node-24/node.exe'), '');
  assert.equal(await shippedNode(path.join(dir, 'node'), 14, 'win32'), path.join(dir, 'node/node-24/node.exe'));
  await assert.rejects(shippedNode(path.join(dir, 'node'), 13, 'win32'), /Install it again/);

  await put(path.join(dir, 'Node/node-22/node.exe'), '');
  await removeOldNode(path.join(dir, 'Node'));
  assert.equal(await exists(path.join(dir, 'Node')), false);
  await put(path.join(dir, 'Other/node-22/node.exe'), '');
  await put(path.join(dir, 'Other/mine.txt'), '');
  await removeOldNode(path.join(dir, 'Other'));
  assert.deepEqual(await fs.readdir(path.join(dir, 'Other')), ['mine.txt']);
});
