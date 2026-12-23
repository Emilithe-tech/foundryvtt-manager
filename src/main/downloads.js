import { BrowserWindow, session } from 'electron';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isZip } from '../core/files.js';
import { RELEASES_URL, downloadUrl, parseReleases } from '../core/releases.js';

const SITE = 'https://foundryvtt.com';
const onSite = (url) => { try { const u = new URL(url); return u.protocol === 'https:' && (u.hostname === 'foundryvtt.com' || u.hostname.endsWith('.foundryvtt.com')); } catch { return false; } };

/** Foundry's site in its own browser session: signing in, the release list, and package downloads. */
export class Downloads extends EventEmitter {
  constructor(manager) {
    super();
    this.manager = manager;
    this.session = session.fromPartition('persist:foundry');
    this.session.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    this.active = null;
    this.pending = null;
    this.error = null;
    this.window = null;
    this.signedIn = false;
    this.releases = [];
    this.session.on('will-download', (_event, item) => this.#receive(item));
    this.session.cookies.on('changed', (_event, cookie) => {
      if (cookie.name === 'sessionid' && cookie.domain.includes('foundryvtt.com')) this.#checkSignIn();
    });
  }

  view() {
    return { signedIn: this.signedIn, releases: this.releases, active: this.active && { version: this.active.version, percent: this.active.percent, unpacking: !!this.active.unpacking }, error: this.error };
  }

  async init() { await this.#checkSignIn(); await this.loadReleases(); }

  async #checkSignIn() {
    const was = this.signedIn;
    this.signedIn = (await this.session.cookies.get({ url: SITE, name: 'sessionid' })).length > 0;
    if (this.signedIn && !was && this.pending) {
      const version = this.pending;
      this.pending = null;
      this.window?.close();
      this.download(version);
    }
    this.emit('change');
  }

  async loadReleases() {
    try {
      const res = await this.session.fetch(RELEASES_URL);
      const list = res.ok ? parseReleases(await res.text()) : [];
      if (list.length) this.releases = list;
    } catch { /* Offline: installed versions still show. */ }
    this.emit('change');
  }

  signIn(url = `${SITE}/auth/login/`) {
    if (this.window) { this.window.focus(); return; }
    this.window = new BrowserWindow({
      width: 1100, height: 820, title: 'Foundry Virtual Tabletop', autoHideMenuBar: true,
      webPreferences: { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
    });
    this.window.webContents.setWindowOpenHandler(({ url: to }) => {
      if (onSite(to)) this.window?.loadURL(to);
      return { action: 'deny' };
    });
    this.window.on('closed', () => { this.window = null; this.pending = null; this.emit('change'); });
    this.window.loadURL(url).catch(() => {});
  }

  async signOut() {
    await this.session.clearStorageData();
    await this.#checkSignIn();
  }

  download(version) {
    if (this.active) return;
    this.error = null;
    if (!this.signedIn) { this.pending = version; this.signIn(); return; }
    this.active = { version, percent: 0, item: null };
    this.emit('change');
    this.session.downloadURL(downloadUrl(version));
    // Foundry answers a refused request with a web page, which may never become a download.
    this.active.timer = setTimeout(() => { if (this.active && !this.active.item) this.#fail('Foundry did not send the download. Sign in again, or paste a timed link from your licence page.'); }, 30000);
  }

  downloadLink(link) {
    let url;
    try { url = new URL(link.trim()); } catch { throw new Error('That is not a link.'); }
    if (url.protocol !== 'https:') throw new Error('The link has to start with https.');
    if (this.active) throw new Error('Wait for the current download to finish.');
    this.error = null;
    this.active = { version: null, percent: 0, item: null };
    this.emit('change');
    this.session.downloadURL(url.href);
    this.active.timer = setTimeout(() => { if (this.active && !this.active.item) this.#fail('That link did not start a download. Timed links stop working after five minutes.'); }, 30000);
  }

  cancel() { this.active?.item?.cancel(); }

  #fail(message) {
    clearTimeout(this.active?.timer);
    this.active = null;
    this.error = message;
    this.emit('change');
  }

  async #receive(item) {
    const name = item.getFilename();
    if (this.active?.item) { item.cancel(); return; }
    this.active ??= { version: null, percent: 0, item: null };
    clearTimeout(this.active.timer);
    if (!/\.zip$/i.test(name)) {
      item.cancel();
      this.#fail(/\.(exe|dmg|msi)$/i.test(name)
        ? 'That is the desktop installer. On Foundry’s page, choose Node.js as the operating system.'
        : 'Foundry did not send a zip. Sign in again, or paste a timed link from your licence page.');
      return;
    }
    const file = path.join(os.tmpdir(), `fvm-${Date.now()}.zip`);
    item.setSavePath(file);
    this.active.item = item;
    let shown = -1;
    item.on('updated', () => {
      const total = item.getTotalBytes();
      const percent = total ? Math.floor((item.getReceivedBytes() / total) * 100) : 0;
      if (percent !== shown && this.active) { shown = this.active.percent = percent; this.emit('change'); }
    });
    item.once('done', async (_event, state) => {
      try {
        if (state === 'cancelled') { this.active = null; this.emit('change'); return; }
        if (state !== 'completed') throw new Error('The download was interrupted.');
        if (!(await isZip(file))) throw new Error('Foundry sent a web page instead of the download. Sign out and in again, or paste a timed link from your licence page.');
        this.active.unpacking = true;
        this.emit('change');
        await this.manager.addZip(file);
        this.active = null;
        this.window?.close();
        this.emit('change');
      } catch (err) {
        this.#fail(err.message);
      } finally { await fs.rm(file, { force: true }); }
    });
    this.emit('change');
  }
}
