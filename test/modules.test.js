import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Manager } from '../src/core/manager.js';
import { Catalog, compareVersions, fits, isVerified, parsePackagePage } from '../src/core/packages.js';
import { Runner } from '../src/core/runner.js';
import { Store } from '../src/core/store.js';
import { fakeData, fakeInstall, packageSite, put, readSettings, temp, worldSettings } from './helpers.js';

const exists = (p) => fs.access(p).then(() => true, () => false);
const read = async (p) => JSON.parse(await fs.readFile(p, 'utf8'));

// Test files run at the same time, so this one stays clear of the ports the other picks.
let nextPort = 31000;

const SITE = {
  levels: { title: 'Levels', requires: ['lib'], versions: [{ version: '7.0.3', min: '14' }, { version: '7.0.1', min: '14' }, { version: '6.1.2', min: '12', max: '13' }] },
  lib: { title: 'Library', top: 'lib-main/', versions: [{ version: '1.2.0', min: '12', verified: '14' }] },
  hold: { title: 'Held back', versions: [{ version: '3.0.0', min: '12', verified: '14' }, { version: '2.0.0', min: '12', verified: '14' }] },
  stale: { title: 'Untested', versions: [{ version: '2.0.0', min: '10', verified: '12' }] },
  paid: { title: 'Paid', versions: [{ version: '5.0.0', min: '12', verified: '14', extra: { protected: true, download: undefined } }] },
  liar: { title: 'Wrong file', versions: [{ version: '2.0.0', min: '12', verified: '14', wrong: { version: '9.9.9' } }] },
  pf2e: { type: 'system', title: 'Pathfinder 2e', versions: [{ version: '8.2.1', min: '14' }, { version: '7.8.2', min: '13', max: '13' }] }
};

const module = (dir, id, version, extra = {}) => put(path.join(dir, 'Data/modules', id, 'module.json'), {
  id, title: SITE[id]?.title ?? id, version, compatibility: { minimum: '12' }, manifest: `https://files.test/${id}/latest/manifest`, ...extra
});

async function setup(t) {
  const dir = await temp();
  const runner = new Runner({ startTimeout: 8000, stopTimeout: 4000 });
  t.after(async () => { await runner.stopAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const site = packageSite(SITE);
  const store = await Store.open(path.join(dir, 'home/manager.json'));
  const m = new Manager({ store, runner, defaultRoot: path.join(dir, 'home'), node: async () => process.execPath, fetch: site, gap: 1 });
  const v13 = await m.addVersion(await fakeInstall(path.join(dir, 'f13'), 13, 351));
  const v14 = await m.addVersion(await fakeInstall(path.join(dir, 'f14'), 14, 371));
  const data = await fakeData(path.join(dir, 'a'), [['otari', 'Otari', 'pf2e', '14.371'], ['nether', 'Nether', 'pf2e', '14.371']], 0);
  await put(path.join(data, 'Data/systems/pf2e/system.json'), { id: 'pf2e', title: 'Pathfinder 2e', version: '8.1.0', compatibility: { minimum: '14' }, manifest: 'https://files.test/pf2e/latest/manifest' });
  await module(data, 'levels', '7.0.1', { compatibility: { minimum: '14' }, relationships: { requires: [{ id: 'lib', type: 'module' }] } });
  await module(data, 'hold', '2.0.0');
  await module(data, 'other', '1.0.0', { manifest: undefined });
  await worldSettings(data, 'otari', ['levels', 'other'], ['hold']);
  const add = async (fields) => m.createInstance({ source: 'folder', who: 'me', port: nextPort++, ...fields });
  const main = await add({ folder: data, name: 'Main', versionId: v14.id });
  await m.updateInstance(main.id, { world: 'otari' });
  const version = (id, i = main, kind = 'modules') => m.modules.installed(i, kind, id)?.version;
  return { dir, m, site, data, main, add, v13, v14, version };
}

test('compares versions and Foundry ranges', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.equal(compareVersions('v1.2', '1.2.0'), 0);
  assert.ok(fits({ min: '13', max: '14' }, '14.371'));
  assert.ok(!fits({ min: '13', max: '14.360' }, '14.371'));
  assert.ok(!fits({ min: '14.372' }, '14.371'));
  assert.ok(isVerified({ verified: '14.360' }, '14.371') && !isVerified({ verified: '13' }, '14.371'));
});

test('reads the versions a package page lists', () => {
  const item = (v, range) => `<li class="package-version article"><h4 class="package-title">Version ${v}</h4><span class="tag fromver">${range}</span><a href="https://x.test/m.json?a=1&amp;b=2" title="Manifest Installation URL"></a></li>`;
  assert.deepEqual(parsePackagePage(item('1.0.0', 'Foundry Version 10+ (Verified 14)') + item('1.2.0', 'Foundry Version 14.361 - 14 (Verified 14.370)')), [
    { version: '1.2.0', min: '14.361', max: '14', verified: '14.370', manifest: 'https://x.test/m.json?a=1&b=2' },
    { version: '1.0.0', min: '10', max: null, verified: '14', manifest: 'https://x.test/m.json?a=1&b=2' }
  ]);
});

test('reads a package page only when its manifest is not enough', async (t) => {
  const dir = await temp(t);
  const site = packageSite(SITE);
  const c = new Catalog({ file: path.join(dir, 'p.json'), fetch: site, gap: 1 });
  const manifest = (id) => `https://files.test/${id}/latest/manifest`;
  await c.check([{ id: 'hold', manifest: manifest('hold'), foundry: ['14.371'] }, { id: 'levels', manifest: manifest('levels'), foundry: ['14.371', '13.351'] }, { id: 'nowhere', manifest: null, foundry: ['14.371'] }]);
  assert.deepEqual(site.asked.filter((u) => u.includes('foundryvtt.com')).sort(), ['https://foundryvtt.com/packages/levels/', 'https://foundryvtt.com/packages/nowhere/']);
  assert.equal(c.best('levels', '13.351').version, '6.1.2');
  assert.equal(c.best('levels', '14.371').version, '7.0.3');
  const before = site.asked.length;
  await c.check([{ id: 'hold', manifest: manifest('hold'), foundry: ['14.371'] }]);
  assert.equal(site.asked.length, before);
});

test('a playset made from a world is used without questions, and edits reach the world', async (t) => {
  const { m, data, main } = await setup(t);
  const id = await m.modules.create({ instance: main.id, world: 'otari' });
  assert.deepEqual(m.modules.playset(id).modules, { levels: null, other: null });
  assert.equal(m.modules.playsetFor(main).name, 'Otari');

  await m.modules.take(id, 'other');
  await m.modules.add(id, ['hold']);
  assert.ok((await m.play(main.id)).url);
  await m.stop(main.id);
  const saved = await readSettings(data, 'otari');
  assert.deepEqual(JSON.parse(saved['core.moduleConfiguration'].value), { levels: true, hold: true, other: false });
  assert.equal(saved['core.time'].value, '5');
  assert.equal((await fs.readdir(path.join(m.dir('Backups'), main.id))).length, 1);
  assert.ok(await exists(path.join(data, 'Data/modules/other/module.json')));
});

test('says what a playset turns off the first time, and fetches what is not there', async (t) => {
  const { m, data, main, version } = await setup(t);
  const id = await m.modules.create({ name: 'Table' });
  await m.modules.add(id, ['levels']);
  assert.deepEqual(Object.keys(m.modules.playset(id).modules), ['levels', 'lib']);
  await m.modules.add(id, ['gone']);
  await m.modules.assign(main.id, id);
  const { playset } = await m.play(main.id);
  assert.deepEqual([playset.off, playset.missing, playset.on], [['other'], ['gone'], 2]);
  assert.equal(version('lib'), undefined);
  assert.ok((await m.play(main.id, { playset: { agreed: true } })).url);
  await m.stop(main.id);
  assert.equal(version('lib'), '1.2.0');
  assert.deepEqual(JSON.parse((await readSettings(data, 'otari'))['core.moduleConfiguration'].value), { levels: true, lib: true, other: false, hold: false });
  assert.ok((await m.play(main.id)).url, 'asks only once about the missing one');
});

test('asks what to do with modules turned on in Foundry since', async (t) => {
  const { m, data, main } = await setup(t);
  const id = await m.modules.create({ instance: main.id, world: 'otari' });
  await fs.rm(path.join(data, 'Data/worlds/otari/data/settings'), { recursive: true });
  await worldSettings(data, 'otari', ['levels', 'hold']);
  const { playset } = await m.play(main.id);
  assert.deepEqual([playset.added, playset.removed], [['Held back'], ['other']]);
  await m.play(main.id, { playset: { changes: 'keep' } });
  assert.deepEqual(Object.keys(m.modules.playset(id).modules), ['levels', 'hold']);
});

test('an instance can use another version than its playset', async (t) => {
  const { m, main, data, version, dir, v14, add } = await setup(t);
  const id = await m.modules.create({ instance: main.id, world: 'otari' });
  await m.modules.setVersion(main.id, 'levels', '7.0.3');
  assert.equal(version('levels'), '7.0.3');
  assert.ok(await exists(path.join(m.dir('Library'), 'modules/levels/7.0.1/module.json')));
  await m.modules.setVersion(main.id, 'levels', '7.0.1');
  assert.deepEqual([version('levels'), main.versions.levels], ['7.0.1', '7.0.1']);

  // A copy of the world elsewhere follows the playset, which holds the module at another version.
  await m.modules.pin(id, 'levels', '7.0.3');
  const second = await add({ source: 'copy', from: main.id, world: 'otari', name: 'Second', versionId: v14.id });
  await m.modules.assign(second.id, id);
  await m.play(second.id, { playset: { agreed: true } });
  await m.stop(second.id);
  assert.equal(version('levels', second), '7.0.3');
  assert.ok((await m.play(main.id)).url);
  await m.stop(main.id);
  assert.equal(version('levels'), '7.0.1');
  await m.modules.setVersion(main.id, 'levels', '');
  assert.deepEqual([version('levels'), main.versions.levels], ['7.0.3', undefined]);
  assert.equal(await exists(path.join(data, '.fvm')), false);
});

test('a newer Foundry gets the versions that run on it', async (t) => {
  const { m, dir, v13, add, version } = await setup(t);
  const old = await fakeData(path.join(dir, 'b'), [['past', 'Past', 'pf2e', '13.351']], 0);
  await worldSettings(old, 'past', []);
  const i = await add({ folder: old, name: 'Old', versionId: v13.id });
  const id = await m.modules.create({ name: 'Any' });
  await m.modules.add(id, ['levels']);
  await m.modules.assign(i.id, id);
  await m.play(i.id);
  await m.stop(i.id);
  assert.equal(version('levels', i), '6.1.2');
});

test('lists and installs updates, and backs up worlds before a system update', async (t) => {
  const { m, main, data, version } = await setup(t);
  await module(data, 'stale', '1.0.0');
  await module(data, 'paid', '1.0.0', { protected: true });
  await module(data, 'liar', '1.0.0');
  await module(data, 'dev', '0.1.0');
  await fs.mkdir(path.join(data, 'Data/modules/dev/.git'));
  await put(path.join(data, 'Data/modules/levels/storage/mine.json'), '{}');
  await m.scan(main);
  await m.modules.check();
  const use = (id) => m.view().packages.find((p) => p.id === id).uses[0];
  assert.deepEqual(use('levels').update, { version: '7.0.3', verified: null, protected: false });
  assert.equal(use('stale').update.verified, '12');
  assert.equal(use('paid').update.protected, true);
  assert.ok(use('dev').own && !use('dev').update);

  const one = (kind, id, v) => ({ kind, id, version: v, instances: [main.id] });
  await assert.rejects(m.modules.update([one('modules', 'liar', '2.0.0'), one('modules', 'paid', '5.0.0'), one('systems', 'pf2e', '8.2.1')]), /9\.9\.9[\s\S]*inside Foundry/);
  assert.deepEqual([version('liar'), version('paid'), version('pf2e', main, 'systems')], ['1.0.0', '1.0.0', '8.2.1']);
  assert.equal((await fs.readdir(path.join(m.dir('Backups'), main.id))).length, 2);
  await assert.rejects(m.modules.update([one('systems', 'pf2e', '7.8.2')]), /cannot go back/);
  await m.play(main.id);
  await assert.rejects(m.modules.update([one('modules', 'levels', '7.0.3')]), /Stop Main/);
  await m.stop(main.id);
  assert.equal(m.view().working, null);
  assert.deepEqual((await fs.readdir(m.dir('Library'))).filter((n) => n.startsWith('.new')), []);
});

test('a module in development is linked, not copied', async (t) => {
  const { m, main, data, dir, v14, add } = await setup(t);
  await module(data, 'dev', '0.1.0');
  await put(path.join(data, 'Data/modules/dev/.git/HEAD'), 'x');
  await m.scan(main);
  const other = await fakeData(path.join(dir, 'c'), [['w', 'W', 'pf2e', '14.371']], 0);
  await worldSettings(other, 'w', []);
  const i = await add({ folder: other, name: 'Other', versionId: v14.id });
  const id = await m.modules.create({ name: 'Dev' });
  await m.modules.add(id, ['dev']);
  await m.modules.assign(i.id, id);
  await m.play(i.id);
  await m.stop(i.id);
  assert.ok((await fs.lstat(path.join(other, 'Data/modules/dev'))).isSymbolicLink());
  await put(path.join(data, 'Data/modules/dev/module.json'), { id: 'dev', title: 'dev', version: '0.2.0' });
  assert.equal((await read(path.join(other, 'Data/modules/dev/module.json'))).version, '0.2.0');
});

test('removing a playset leaves the world as it was', async (t) => {
  const { m, data, main } = await setup(t);
  const id = await m.modules.create({ instance: main.id, world: 'otari' });
  const copy = await m.modules.create({ copy: id });
  assert.equal(m.modules.playset(copy).name, 'Otari 2');
  await m.modules.remove(id);
  assert.deepEqual(main.playsets, {});
  await m.play(main.id);
  await m.stop(main.id);
  assert.equal(JSON.parse((await readSettings(data, 'otari'))['core.moduleConfiguration'].value).other, true);
});
