import fs, { createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

const { promises: fsp } = fs;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Rename, waiting out the moments when a virus scanner or indexer on Windows holds a file open. */
export async function move(from, to) {
  for (let tries = 0; ; tries++) {
    try { return await fsp.rename(from, to); } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || tries === 8) throw err;
      await wait(150 * (tries + 1));
    }
  }
}

const COPY = {
  recursive: true, force: false, errorOnExist: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE,
  // Windows only lets administrators and developer mode create links, so copy what they point at.
  dereference: true,
  filter: (from) => fsp.stat(from).then(() => true, () => false)
};

/** Copy a folder so that it appears under its final name only once it is complete. */
export async function copyFolder(from, to) {
  const partial = `${to}.partial`;
  await fsp.rm(partial, { recursive: true, force: true });
  try {
    await fsp.cp(from, partial, COPY);
    await move(partial, to);
  } catch (err) {
    await fsp.rm(partial, { recursive: true, force: true });
    throw err;
  }
}

const text = async (stream) => {
  const parts = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts).toString('utf8');
};

export async function isZip(file) {
  const handle = await fsp.open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4), 0, 4, 0);
    return bytesRead === 4 && buffer.readUInt32LE() === 0x04034b50;
  } finally { await handle.close(); }
}

/** Unpack a zip into `dir`. Links inside it are replaced by copies of what they point at. */
export async function unzip(file, dir) {
  const root = path.resolve(dir);
  const inside = (p) => p === root || p.startsWith(root + path.sep);
  const links = [];
  const zip = await yauzl.openPromise(file, { lazyEntries: true });
  for await (const entry of zip.eachEntry()) {
    const target = path.resolve(root, entry.fileName);
    if (!inside(target)) throw new Error(`${entry.fileName} points outside the folder.`);
    const mode = entry.versionMadeBy >> 8 === 3 ? entry.externalFileAttributes >>> 16 : 0;
    if (entry.fileName.endsWith('/')) { await fsp.mkdir(target, { recursive: true }); continue; }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const stream = await zip.openReadStreamPromise(entry);
    if ((mode & 0o170000) === 0o120000) links.push([target, path.resolve(path.dirname(target), await text(stream))]);
    else await pipeline(stream, createWriteStream(target, { mode: mode & 0o777 || 0o644 }));
  }
  for (const [target, source] of links) {
    // Command shortcuts are never used to run the program.
    if (path.basename(path.dirname(target)) === '.bin' || !inside(source) || inside(target) && target.startsWith(source + path.sep)) continue;
    if (await fsp.stat(source).then(() => true, () => false)) await fsp.cp(source, target, { recursive: true });
  }
}
