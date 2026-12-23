// Fetches the Node programs that are shipped inside the app, into runtime/<system>-<arch>.
// electron-builder calls it before packaging; `npm start` runs it for this computer.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { NODE_MAJORS } from '../src/core/node-runtime.js';

const run = promisify(execFile);
const RUNTIME = fileURLToPath(new URL('../runtime', import.meta.url));
const SYSTEM = { win32: 'win', darwin: 'mac', linux: 'linux' };
const ARCH = { 1: 'x64', 3: 'arm64' };

export function pickBuild(sums, major, platform, arch) {
  const want = platform === 'win32'
    ? new RegExp(`^win-${arch}/node\\.exe$`)
    : new RegExp(`^node-v${major}\\.\\d+\\.\\d+-${platform}-${arch}\\.tar\\.gz$`);
  for (const line of sums.split('\n')) {
    const [hash, name] = line.trim().split(/\s+/);
    if (name && want.test(name)) return { hash, name };
  }
  return null;
}

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function getNode(major, platform, arch) {
  const dir = path.join(RUNTIME, `${SYSTEM[platform]}-${arch}`, `node-${major}`);
  const base = `https://nodejs.org/dist/latest-v${major}.x`;
  const build = pickBuild(String(await get(`${base}/SHASUMS256.txt`)), major, platform, arch);
  if (!build) throw new Error(`There is no Node ${major} for ${platform} ${arch}.`);
  const mark = path.join(dir, 'build.txt');
  if (await fs.readFile(mark, 'utf8').then((s) => s.trim() === build.hash, () => false)) return;

  console.log(`Getting Node ${major} for ${platform} ${arch}`);
  const bytes = await get(`${base}/${build.name}`);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== build.hash) throw new Error('The Node download did not match its checksum.');
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  if (platform === 'win32') {
    await fs.writeFile(path.join(dir, 'node.exe'), bytes);
  } else {
    await fs.writeFile(path.join(dir, 'node.tar.gz'), bytes);
    await run('tar', ['-xzf', 'node.tar.gz', '--strip-components=2', `${build.name.replace(/\.tar\.gz$/, '')}/bin/node`], { cwd: dir });
    await fs.rm(path.join(dir, 'node.tar.gz'));
  }
  await fs.writeFile(path.join(dir, 'LICENSE'), await get(`https://raw.githubusercontent.com/nodejs/node/v${major}.x/LICENSE`));
  await fs.writeFile(mark, build.hash);
}

const getAll = (platform, arch) => Promise.all(NODE_MAJORS.map((major) => getNode(major, platform, arch)));

export default ({ electronPlatformName, arch }) => getAll(electronPlatformName, ARCH[arch]);

if (process.argv[1] === fileURLToPath(import.meta.url)) await getAll(process.platform, process.arch);
