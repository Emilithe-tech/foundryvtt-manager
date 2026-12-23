import fs from 'node:fs/promises';
import path from 'node:path';

export const NODE_MAJORS = [22, 24];

/** Foundry 14 and later need Node 24; earlier versions use Node 22. */
export const nodeMajorFor = (generation) => (generation >= 14 ? 24 : 22);

/** The Node program shipped with the app for this Foundry generation. */
export async function shippedNode(root, generation, platform = process.platform) {
  const bin = path.join(root, `node-${nodeMajorFor(generation)}`, platform === 'win32' ? 'node.exe' : 'node');
  if (!(await fs.access(bin).then(() => true, () => false))) throw new Error('Part of FoundryVTT Manager is missing. Install it again.');
  return bin;
}

/** Versions up to 0.1.2 kept downloaded copies of Node here. */
export async function removeOldNode(dir) {
  for (const major of NODE_MAJORS) {
    for (const end of ['', '.partial']) await fs.rm(path.join(dir, `node-${major}${end}`), { recursive: true, force: true }).catch(() => {});
  }
  await fs.rmdir(dir).catch(() => {});
}
