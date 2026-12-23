import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { readJson } from './foundry.js';

// Foundry holds Config/options.json.lock while it runs and touches it every few seconds.
// It treats a lock that has not been touched for ten seconds as left behind, and starts anyway.
const STALE = 10000;
const POLL = 500;

const lockTime = (dataPath) => fs.stat(path.join(dataPath, 'Config', 'options.json.lock')).then((s) => s.mtimeMs, () => null);

export async function isLocked(dataPath) {
  const at = await lockTime(dataPath);
  return at !== null && at >= Date.now() - STALE;
}

/** Wait out a lock whose Foundry has just closed or was killed. Returns true if it is still held. */
export async function heldLock(dataPath, { onWait = () => {}, limit = STALE + 3000 } = {}) {
  const until = Date.now() + limit;
  const first = await lockTime(dataPath);
  if (!(await isLocked(dataPath))) return false;
  onWait();
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, POLL));
    if (!(await isLocked(dataPath))) return false;
    if ((await lockTime(dataPath)) !== first) return true;
  }
  return true;
}

/** Where a Foundry using this data folder answers, from the options it was started with. */
export async function foundryUrl(dataPath, port) {
  const options = (await readJson(path.join(dataPath, 'Config', 'options.json'))) ?? {};
  const scheme = options.sslKey && options.sslCert ? 'https' : 'http';
  const prefix = options.routePrefix ? `/${String(options.routePrefix).replace(/^\/|\/$/g, '')}` : '';
  return `${scheme}://localhost:${port ?? options.port ?? 30000}${prefix}/`;
}

/** What Foundry says about itself, or null when nothing answers there. */
export const foundryStatus = (url) => new Promise((resolve) => {
  const req = (url.startsWith('https') ? https : http).get(`${url}api/status`, { rejectUnauthorized: false, timeout: 2000 }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; if (body.length > 20000) req.destroy(); });
    res.on('end', () => { try { const json = JSON.parse(body); resolve(typeof json?.active === 'boolean' ? json : null); } catch { resolve(null); } });
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(null));
  req.on('close', () => resolve(null));
});
