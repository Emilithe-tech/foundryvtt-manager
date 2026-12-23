import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { foundryUrl } from './lock.js';

const HOOK = fileURLToPath(new URL('./stop-hook.cjs', import.meta.url)).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');

export const IN_USE = 'Another Foundry is using this data folder. Close it, then press Play again.';

export const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(port, () => s.close(() => resolve(true)));
});

const answers = (url) => new Promise((resolve) => {
  const lib = url.startsWith('https') ? https : http;
  const req = lib.get(url, { rejectUnauthorized: false, timeout: 2000 }, (res) => { res.resume(); resolve(true); });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(false));
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class Runner extends EventEmitter {
  #running = new Map();

  constructor({ startTimeout = 90000, stopTimeout = 12000 } = {}) {
    super();
    this.startTimeout = startTimeout;
    this.stopTimeout = stopTimeout;
  }

  status(id) { return this.#running.get(id)?.status ?? 'stopped'; }
  url(id) { return this.#running.get(id)?.url ?? null; }
  world(id) { return this.#running.get(id)?.world ?? null; }
  get ids() { return [...this.#running.keys()]; }

  async start({ id, node, main, dataPath, port, world, open }) {
    if (this.#running.has(id)) throw new Error('This instance is already running.');
    const entry = { status: 'starting', url: null, world: world ?? null, child: null, log: [], stopping: false };
    this.#running.set(id, entry);
    this.emit('change');
    try {
      if (!(await portFree(port))) throw new Error(`Port ${port} is in use. Close what is using it or give this instance another port.`);
      entry.url = await foundryUrl(dataPath, port);

      const args = ['--require', HOOK, main, `--dataPath=${dataPath}`, `--port=${port}`, '--noupdate'];
      if (world) args.push(`--world=${world}`);
      if (!open) args.push('--noupnp');
      const env = { ...process.env };
      delete env.NODE_OPTIONS;
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(node, args, { cwd: path.dirname(main), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      entry.child = child;

      const keep = (chunk) => {
        entry.log.push(...String(chunk).split(/\r?\n/).filter(Boolean));
        entry.log.splice(0, Math.max(0, entry.log.length - 60));
      };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      let gone = null;
      entry.exit = new Promise((resolve) => {
        const done = (why) => {
          if (gone) return;
          gone = why;
          this.#running.delete(id);
          this.emit('change');
          if (entry.status === 'running' && !entry.stopping) this.emit('crash', id, entry.log.slice(-8).join('\n'));
          resolve();
        };
        child.once('error', (err) => { keep(err.message); done(err.message); });
        child.once('close', (code) => done(`exit ${code}`));
      });

      const until = Date.now() + this.startTimeout;
      while (!gone && !entry.stopping && Date.now() < until) {
        if (await answers(entry.url)) {
          if (gone || entry.stopping) break;
          entry.status = 'running';
          this.emit('change');
          return entry.url;
        }
        await wait(300);
      }
      if (entry.stopping) return null;
      if (!gone) await this.stop(id);
      if (entry.log.some((line) => line.includes('already locked by another process'))) throw new Error(IN_USE);
      throw new Error(`Foundry did not start.\n${entry.log.slice(-8).join('\n')}`.trim());
    } catch (err) {
      if (!entry.child) { this.#running.delete(id); this.emit('change'); }
      throw err;
    }
  }

  async stop(id) {
    const entry = this.#running.get(id);
    if (!entry?.child) return;
    entry.stopping = true;
    entry.status = 'stopping';
    this.emit('change');
    if (entry.child.connected) entry.child.send('fvm:stop', () => {});
    else entry.child.kill();
    const timer = setTimeout(() => entry.child.kill('SIGKILL'), this.stopTimeout);
    await entry.exit;
    clearTimeout(timer);
  }

  stopAll() { return Promise.all(this.ids.map((id) => this.stop(id))); }
}
