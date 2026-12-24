import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFolder } from './files.js';

const SCRIPT = fileURLToPath(new URL('./world-modules.cjs', import.meta.url)).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
const settings = (dataPath, world) => path.join(dataPath, 'Data', 'worlds', world, 'data', 'settings');

const run = ({ node, main, folder, input }) => new Promise((resolve, reject) => {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(node, [SCRIPT, main, folder], { env, windowsHide: true });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  child.once('error', reject);
  child.once('close', (code) => (code ? reject(new Error(`The world’s settings could not be read.\n${err.trim()}`)) : resolve(JSON.parse(out))));
  child.stdin.on('error', () => {});
  child.stdin.end(input ? JSON.stringify(input) : '');
});

/** The modules a world has on, or null for a world that has never been opened. */
export async function modulesOn({ node, main, dataPath, world }) {
  const folder = settings(dataPath, world);
  if (!(await fs.access(path.join(folder, 'CURRENT')).then(() => true, () => false))) return null;
  return (await run({ node, main, folder })).on;
}

/** Turn on exactly `on`, after copying the world's settings into `backups`. The newest five copies are kept. */
export async function setModulesOn({ node, main, dataPath, world, on, backups }) {
  const folder = settings(dataPath, world);
  await fs.mkdir(backups, { recursive: true });
  await copyFolder(folder, path.join(backups, `${world}-settings-${new Date().toISOString().replace(/[:.]/g, '-')}`));
  const old = (await fs.readdir(backups)).filter((n) => n.startsWith(`${world}-settings-`)).sort().slice(0, -5);
  for (const name of old) await fs.rm(path.join(backups, name), { recursive: true, force: true });
  await run({ node, main, folder, input: { on } });
}
