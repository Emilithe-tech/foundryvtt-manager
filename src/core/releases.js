import fs from 'node:fs/promises';
import path from 'node:path';
import { isZip, move, unzip } from './files.js';
import { inspectInstall } from './foundry.js';

export const RELEASES_URL = 'https://foundryvtt.com/releases/';

/** The separate Node.js package exists from version 13; before that the Linux package carries the same files. */
export const downloadUrl = (version) => {
  const [generation, build] = version.split('.').map(Number);
  return `https://foundryvtt.com/releases/download?build=${build}&platform=${generation >= 13 ? 'node' : 'linux'}`;
};

/** Read version numbers and channels out of Foundry's public release list. */
export function parseReleases(html) {
  const hits = [...html.matchAll(/\/releases\/(\d{2})\.(\d{3,})\b/g)];
  const found = new Map();
  hits.forEach((hit, i) => {
    const version = `${hit[1]}.${hit[2]}`;
    const next = hits.slice(i + 1).find((h) => `${h[1]}.${h[2]}` !== version);
    const text = html.slice(hit.index, next?.index ?? hit.index + 1500).replace(/<[^>]*>/g, ' ');
    const channel = text.match(/\b(Stable|Testing|Development|Prototype)\b/i)?.[1];
    const entry = found.get(version) ?? { version, generation: Number(hit[1]), build: Number(hit[2]), channel: null };
    entry.channel ??= channel ? channel.toLowerCase() : null;
    found.set(version, entry);
  });
  return [...found.values()].sort((a, b) => b.build - a.build);
}

/** Unpack a downloaded Foundry package into `versions`, named by the version found inside it. */
export async function installZip(zip, versions) {
  if (!(await isZip(zip))) throw new Error('That file is not a zip.');
  await fs.mkdir(versions, { recursive: true });
  const partial = await fs.mkdtemp(path.join(versions, '.unpack-'));
  try {
    await unzip(zip, partial).catch((err) => { throw new Error(`The zip could not be unpacked: ${err.message}`); });
    const found = await inspectInstall(partial);
    if (!found) throw new Error('That zip is not a Foundry package. On Foundry’s page, choose Node.js as the operating system.');
    const target = path.join(versions, found.version);
    const already = await inspectInstall(target);
    if (already) return already;
    await fs.rm(target, { recursive: true, force: true });
    await move(partial, target);
    return inspectInstall(target);
  } finally {
    await fs.rm(partial, { recursive: true, force: true });
  }
}
