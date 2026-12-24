import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { copyFolder } from './files.js';

const exists = (p) => fs.access(p).then(() => true, () => false);
const generationOf = (v) => Number.parseInt(v, 10) || 0;
export const readJson = async (p) => {
  try { return JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/, '')); } catch { return null; }
};

/** Find a Foundry program folder at or below `dir`. Returns null when there is none. */
export async function inspectInstall(dir) {
  for (const sub of ['', 'resources/app', 'Contents/Resources/app']) {
    const app = path.join(dir, sub);
    const pkg = await readJson(path.join(app, 'package.json'));
    const generation = Number(pkg?.release?.generation);
    const build = Number(pkg?.release?.build);
    if (!generation || !build) continue;
    for (const main of ['main.js', 'main.mjs']) {
      if (await exists(path.join(app, main))) {
        return { version: `${generation}.${build}`, generation, build, appPath: app, main: path.join(app, main) };
      }
    }
  }
  return null;
}

/** Folders where Foundry's own installers put the program and its data. */
export function defaultLocations(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') {
    return {
      installs: [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]
        .filter(Boolean).map((p) => path.join(p, 'Foundry Virtual Tabletop')),
      data: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'FoundryVTT')].filter(Boolean)
    };
  }
  if (platform === 'darwin') {
    return {
      installs: ['/Applications', path.join(home, 'Applications')].flatMap((p) => [
        path.join(p, 'Foundry Virtual Tabletop.app'), path.join(p, 'FoundryVTT.app')]),
      data: [path.join(home, 'Library/Application Support/FoundryVTT')]
    };
  }
  return {
    installs: [path.join(home, 'foundryvtt'), path.join(home, 'FoundryVTT'), '/opt/foundryvtt'],
    data: [path.join(env.XDG_DATA_HOME || path.join(home, '.local/share'), 'FoundryVTT'), path.join(home, 'foundrydata')]
  };
}

export async function findExisting(locations = defaultLocations()) {
  const installs = [];
  for (const dir of locations.installs) {
    const found = await inspectInstall(dir);
    if (found) installs.push(found);
  }
  // Foundry keeps its options in the default folder even when the worlds were moved elsewhere.
  const folders = new Set();
  for (const dir of locations.data) {
    const moved = (await readJson(path.join(dir, 'Config', 'options.json')))?.dataPath;
    for (const p of [dir, typeof moved === 'string' && path.isAbsolute(moved) ? moved : null]) if (p) folders.add(path.resolve(p));
  }
  const data = [];
  for (const dir of folders) {
    if (!(await exists(path.join(dir, 'Data')))) continue;
    const worlds = (await listWorlds(dir)).length;
    if (worlds || folders.size === 1) data.push({ path: dir, worlds });
  }
  return { installs, data };
}

const isDir = (p) => fs.stat(p).then((s) => s.isDirectory(), () => false);

/** True for the folder that holds worlds, modules and systems, one level inside the data folder. */
async function isInnerData(dir) {
  if (path.basename(dir).toLowerCase() !== 'data') return false;
  return (await Promise.all(['worlds', 'modules', 'systems'].map((d) => isDir(path.join(dir, d))))).some(Boolean);
}

/** Where the folder pickers open: the Foundry program and data folder on this computer, or the places they normally sit. */
export async function pickerFolders(locations = defaultLocations()) {
  const { installs, data } = await findExisting(locations);
  const first = async (dirs) => { for (const d of dirs) if (await isDir(d)) return d; };
  const best = [...data].sort((a, b) => b.worlds - a.worlds)[0]?.path;
  return {
    program: await first([...(installs.length ? locations.installs : []), ...locations.installs.map((d) => path.dirname(d))]),
    data: await first([best, ...locations.data, ...locations.data.map((d) => path.dirname(d))].filter(Boolean))
  };
}

/**
 * The data folder meant by `picked`, which may be the folder itself, the Data folder in it,
 * anything further inside, the folder around it, or the Foundry program. Returns null when there is none.
 */
export async function resolveDataFolder(picked, locations = defaultLocations()) {
  const start = path.resolve(picked);
  let root = null;
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (await isInnerData(dir)) root = path.dirname(dir);
    if (dir === path.dirname(dir)) break;
  }
  if (root) return root;
  if (await isDir(path.join(start, 'Data'))) return start;
  if (await isDir(path.join(path.dirname(start), 'Data')) && /^(config|logs|backups)$/i.test(path.basename(start))) return path.dirname(start);
  for (const name of ['FoundryVTT', 'foundrydata']) if (await isDir(path.join(start, name, 'Data'))) return path.join(start, name);
  if (await inspectInstall(start)) return (await findExisting({ installs: [], data: locations.data })).data[0]?.path ?? null;
  return null;
}

async function listPackages(dir, manifest) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const all = await Promise.all(entries
    .filter((e) => e.isDirectory() || e.isSymbolicLink())
    .map(async (e) => ({ folder: e.name, json: await readJson(path.join(dir, e.name, manifest)) })));
  return all.filter((e) => e.json);
}

const byTitle = (a, b) => a.title.localeCompare(b.title);

export async function listWorlds(dataPath) {
  const data = path.join(dataPath, 'Data');
  const [worlds, systems] = await Promise.all([
    listPackages(path.join(data, 'worlds'), 'world.json'),
    listPackages(path.join(data, 'systems'), 'system.json')
  ]);
  const titles = new Map(systems.map((s) => [s.json.id ?? s.json.name ?? s.folder, String(s.json.title ?? s.folder)]));
  return worlds.map(({ folder, json }) => ({
    id: folder,
    title: String(json.title || folder),
    system: String(json.system ?? ''),
    systemTitle: titles.get(json.system) ?? String(json.system ?? ''),
    systemInstalled: titles.has(json.system),
    core: String(json.coreVersion ?? json.compatibility?.verified ?? ''),
    lastPlayed: json.lastPlayed ? String(json.lastPlayed) : null,
    background: typeof json.background === 'string' ? json.background : null
  })).sort(byTitle);
}

const text = (v) => (v === undefined || v === null || v === '' ? null : String(v));

/** The Foundry versions a manifest says it runs on. */
export const rangeOf = (json) => ({
  min: text(json.compatibility?.minimum ?? json.minimumCoreVersion),
  max: text(json.compatibility?.maximum),
  verified: text(json.compatibility?.verified ?? json.compatibleCoreVersion)
});

export const describe = (id, json) => ({
  id,
  title: String(json.title || id),
  version: String(json.version ?? ''),
  ...rangeOf(json),
  manifest: text(json.manifest),
  protected: json.protected === true,
  requires: [...(json.relationships?.requires ?? [])].filter((r) => (r.type ?? 'module') === 'module').map((r) => r.id)
});

/** Installed modules or systems. `own` marks a folder someone develops in, which is never replaced. */
async function listInstalled(dir, manifest) {
  return Promise.all((await listPackages(dir, manifest)).map(async ({ folder, json }) => ({
    ...describe(folder, json),
    own: (await exists(path.join(dir, folder, '.git'))) || (await fs.lstat(path.join(dir, folder))).isSymbolicLink()
  }))).then((list) => list.sort(byTitle));
}

export const listModules = (dataPath) => listInstalled(path.join(dataPath, 'Data', 'modules'), 'module.json');
export const listSystems = (dataPath) => listInstalled(path.join(dataPath, 'Data', 'systems'), 'system.json');

/** Absolute path of a world's background picture, or null when it is missing or outside the data folder. */
export async function worldPicture(dataPath, world) {
  if (!world?.background || /^[a-z]+:/i.test(world.background)) return null;
  const root = path.resolve(dataPath, 'Data');
  let rel;
  try { rel = decodeURIComponent(world.background.split('?')[0]); } catch { return null; }
  const file = path.resolve(root, rel.replace(/^\/+/, ''));
  if (!file.startsWith(root + path.sep) || !/\.(jpe?g|png|webp|gif|avif|svg)$/i.test(file)) return null;
  return (await exists(file)) ? file : null;
}

/** What starting `world` on `version` would do to it: 'ok', 'upgrade' (one way) or 'blocked'. */
export function worldFit(world, version) {
  const from = generationOf(world?.core);
  const to = generationOf(version);
  if (!from || !to || from === to) return 'ok';
  return from < to ? 'upgrade' : 'blocked';
}

export const newestWorld = (worlds) => Math.max(0, ...worlds.map((w) => generationOf(w.core)));

/** Copy modules between data folders, keeping any that are already there. A developer's linked folder is copied as files. */
export async function copyModules({ from, to, ids, onStep = () => {} }) {
  for (const [i, id] of ids.entries()) {
    onStep(`Copying modules, ${i + 1} of ${ids.length}`);
    const target = path.join(to, 'Data', 'modules', id);
    if (await exists(target)) continue;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await copyFolder(await fs.realpath(path.join(from, 'Data', 'modules', id)), target);
  }
}

export async function createDataFolder(dataPath) {
  for (const d of ['Config', 'Logs', 'Data/worlds', 'Data/systems', 'Data/modules']) {
    await fs.mkdir(path.join(dataPath, d), { recursive: true });
  }
}

/** Copy a world with its game system, and optionally the modules, into another data folder. */
export async function copyWorld({ from, worldId, to, modules = false, onStep = () => {} }) {
  const src = path.join(from, 'Data');
  const dst = path.join(to, 'Data');
  const world = await readJson(path.join(src, 'worlds', worldId, 'world.json'));
  if (!world) throw new Error(`There is no world called ${worldId} in that instance.`);
  if (await exists(path.join(dst, 'worlds', worldId))) throw new Error(`${world.title} is already in that folder.`);
  await createDataFolder(to);

  onStep('Copying the game system');
  const system = (await listPackages(path.join(src, 'systems'), 'system.json'))
    .find((s) => (s.json.id ?? s.json.name) === world.system);
  if (system && !(await exists(path.join(dst, 'systems', system.folder)))) {
    await copyFolder(path.join(src, 'systems', system.folder), path.join(dst, 'systems', system.folder));
  }
  if (modules) {
    await copyModules({ from, to, ids: (await listModules(from)).map((m) => m.id), onStep });
  }
  onStep('Copying the world');
  await copyFolder(path.join(src, 'worlds', worldId), path.join(dst, 'worlds', worldId));
}

export async function backUpWorld({ dataPath, worldId, backups }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(backups, `${worldId}-${stamp}`);
  await fs.mkdir(backups, { recursive: true });
  await copyFolder(path.join(dataPath, 'Data', 'worlds', worldId), target);
  return target;
}
