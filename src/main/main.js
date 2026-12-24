import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { removeOldNode, shippedNode } from '../core/node-runtime.js';
import { findExisting, pickerFolders } from '../core/foundry.js';
import { Manager } from '../core/manager.js';
import { Runner } from '../core/runner.js';
import { Store } from '../core/store.js';
import { Downloads } from './downloads.js';

const UI = fileURLToPath(new URL('../ui/', import.meta.url));
const PRELOAD = fileURLToPath(new URL('./preload.cjs', import.meta.url));
const ORIGIN = 'fvm://app';

/** Foundry versions and worlds are large, so they stay out of the roaming profile on Windows. */
function homeFolder() {
  if (process.env.FVM_HOME) return path.resolve(process.env.FVM_HOME);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'FoundryVTT Manager');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'FoundryVTT Manager');
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), 'foundryvtt-manager');
}

const HOME = homeFolder();
const NODE = app.isPackaged
  ? path.join(process.resourcesPath, 'node')
  : path.join(app.getAppPath(), 'runtime', `${{ win32: 'win', darwin: 'mac' }[process.platform] ?? process.platform}-${process.arch}`);
app.setPath('userData', path.join(HOME, 'App'));
app.setPath('sessionData', path.join(HOME, 'App'));
protocol.registerSchemesAsPrivileged([{ scheme: 'fvm', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win = null;
let manager = null;
let downloads = null;
let quitting = false;

const state = () => ({ ...manager.view(), site: downloads.view(), appVersion: app.getVersion() });
let queued = false;
function push() {
  if (queued) return;
  queued = true;
  setTimeout(() => { queued = false; if (win && !win.isDestroyed()) win.webContents.send('state', state()); }, 30);
}
const notice = (text) => { if (win && !win.isDestroyed()) win.webContents.send('notice', text); };

async function choose(options) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, options);
  return canceled ? null : filePaths[0];
}

const openGame = (id) => { const url = manager.runner.url(id); if (url) return shell.openExternal(url); };

const actions = {
  state: async () => state(),
  refresh: () => manager.refresh(),
  findExisting: () => findExisting(),
  select: (id) => manager.select(id),
  layout: (name) => manager.setLayout(name),
  nextPort: () => manager.nextPort(),
  create: async (fields) => (await manager.createInstance(fields)).id,
  update: (id, changes) => manager.updateInstance(id, { ...changes, picture: undefined }),
  remove: (id) => manager.removeInstance(id),
  play: async (id, options) => {
    const result = await manager.play(id, options);
    if (result.url) await openGame(id);
    return result;
  },
  open: (id) => openGame(id),
  openElsewhere: async (id) => {
    const found = await manager.openElsewhere(id);
    if (found) await shell.openExternal(found.url);
  },
  stop: (id) => manager.stop(id),
  showFolder: (id) => shell.openPath(manager.instance(id).dataPath).then(() => {}),
  changePicture: async (id) => {
    const file = await choose({ properties: ['openFile'], defaultPath: path.join(manager.instance(id).dataPath, 'Data'), filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif'] }] });
    if (file) await manager.setPicture(id, file);
  },
  chooseData: async () => {
    const dir = await choose({ properties: ['openDirectory'], defaultPath: (await pickerFolders()).data });
    return dir ? manager.checkFolder(dir) : null;
  },
  suggestData: async () => manager.suggestFolder(await findExisting()),
  addModules: (id, ids) => manager.addModules(id, ids),
  createPlayset: (from) => manager.modules.create(from),
  renamePlayset: (id, name) => manager.modules.rename(id, name),
  removePlayset: (id) => manager.modules.remove(id),
  addToPlayset: (id, modules) => manager.modules.add(id, modules),
  takeFromPlayset: (id, module) => manager.modules.take(id, module),
  pinModule: (id, module, version) => manager.modules.pin(id, module, version),
  assignPlayset: (id, playset) => manager.modules.assign(id, playset),
  versions: (kind, id) => manager.modules.versions(kind, id),
  keepVersion: (kind, id, version) => manager.modules.keep(kind, id, version),
  setVersion: (id, module, version) => manager.modules.setVersion(id, module, version),
  updatePackages: (list) => manager.modules.update(list),
  checkUpdates: () => manager.modules.check({ again: true }),
  chooseRoot: async () => {
    const dir = await choose({ properties: ['openDirectory', 'createDirectory'], defaultPath: manager.root });
    if (dir) await manager.setRoot(dir);
  },
  addVersion: async (dir) => { await manager.addVersion(dir); },
  adoptLocal: async () => manager.adoptLocal(await findExisting()),
  addVersionFolder: async () => {
    const dir = await choose({ properties: ['openDirectory', 'treatPackageAsDirectory'], defaultPath: (await pickerFolders()).program });
    if (dir) { await manager.addVersion(dir); await manager.adoptLocal(await findExisting()); }
  },
  addVersionFile: async () => {
    const file = await choose({ properties: ['openFile'], defaultPath: app.getPath('downloads'), filters: [{ name: 'Foundry package', extensions: ['zip'] }] });
    if (file) await manager.addZip(file);
  },
  removeVersion: (id) => manager.removeVersion(id),
  download: (version) => { if (/^\d+\.\d+$/.test(version)) downloads.download(version); },
  downloadLink: (link) => downloads.downloadLink(link),
  cancelDownload: () => downloads.cancel(),
  loadReleases: () => downloads.loadReleases(),
  signIn: () => downloads.signIn(),
  signOut: () => downloads.signOut(),
  frame: (color) => { if (process.platform !== 'darwin' && /^#[0-9a-f]{6}$/i.test(color)) win.setTitleBarOverlay({ color: '#00000000', symbolColor: color, height: 44 }); }
};

ipcMain.handle('fvm', async (event, action, args) => {
  if (event.senderFrame?.origin !== ORIGIN && !event.senderFrame?.url.startsWith(`${ORIGIN}/`)) return { error: 'Refused.' };
  if (!Object.hasOwn(actions, action)) return { error: 'Unknown action.' };
  try { return { value: await actions[action](...args) }; } catch (err) { return { error: err.message }; }
});

async function serve(request) {
  const url = new URL(request.url);
  let file = null;
  if (url.hostname === 'app') {
    file = path.join(UI, path.normalize(decodeURIComponent(url.pathname)));
    if (!file.startsWith(UI)) file = null;
  } else if (url.hostname === 'picture') {
    file = manager.picture(...url.pathname.slice(1).split('/').map(decodeURIComponent));
  }
  if (!file) return new Response(null, { status: 404 });
  try { return await net.fetch(pathToFileURL(file).href); } catch { return new Response(null, { status: 404 }); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1040, minHeight: 700, show: false, backgroundColor: '#12231F',
    title: 'FoundryVTT Manager',
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 18, y: 16 } } : { titleBarOverlay: { color: '#00000000', symbolColor: '#ffffff', height: 44 } }),
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.on('focus', () => manager.refresh().catch(() => {}));
  win.on('close', async (event) => {
    const running = manager.runner.ids.length;
    if (quitting || !running) return;
    event.preventDefault();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: [running === 1 ? 'Stop it and close' : `Stop all ${running} and close`, 'Cancel'], defaultId: 1, cancelId: 1,
      message: running === 1 ? 'One instance is still running.' : `${running} instances are still running.`
    });
    if (response !== 0) return;
    await manager.runner.stopAll();
    quitting = true;
    win.close();
  });
  win.on('closed', () => { win = null; });
  win.loadURL(`${ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    await fs.mkdir(HOME, { recursive: true });
    const store = await Store.open(path.join(HOME, 'manager.json'));
    manager = new Manager({ store, runner: new Runner(), defaultRoot: HOME, node: (generation) => shippedNode(NODE, generation), fetch: (url, options) => net.fetch(url, { cache: 'no-store', ...options }) });
    await manager.modules.catalog.load();
    removeOldNode(path.join(manager.root, 'Node'));
    downloads = new Downloads(manager);
    manager.on('change', push);
    downloads.on('change', push);
    manager.runner.on('crash', (id, log) => notice(`${manager.data.instances.find((i) => i.id === id)?.name ?? 'An instance'} stopped by itself.\n${log}`));
    protocol.handle('fvm', serve);
    await manager.refresh();
    if (manager.data.instances.length) await manager.repairFolders().then(findExisting).then((f) => manager.adoptLocal(f)).catch(() => {});
    createWindow();
    downloads.init().catch(() => {});
    if (!process.env.FVM_OFFLINE) manager.modules.check().catch(() => {});
  });
  app.on('activate', () => { if (!win && manager) createWindow(); });
  app.on('window-all-closed', () => app.quit());
}
