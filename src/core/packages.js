import fs from 'node:fs/promises';
import path from 'node:path';
import { move } from './files.js';
import { describe, readJson } from './foundry.js';

const PAGE = (id) => `https://foundryvtt.com/packages/${encodeURIComponent(id)}/`;
const DAY = 24 * 60 * 60 * 1000;

const parts = (v) => String(v ?? '').trim().replace(/^v(?=\d)/i, '').split(/[.+-]/);

/** Negative when `a` is older than `b`, compared part by part as Foundry does. */
export function compareVersions(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [p, q] = [x[i] ?? '0', y[i] ?? '0'];
    if (p === q) continue;
    const [n, m] = [Number(p), Number(q)];
    const diff = Number.isNaN(n) || Number.isNaN(m) ? (p < q ? -1 : 1) : n - m;
    if (diff) return diff;
  }
  return 0;
}

export const sameVersion = (a, b) => compareVersions(a, b) === 0;
/** Whether a version runs on this Foundry version. A maximum of 14 allows every 14 build. */
export function fits({ min, max }, foundry) {
  if (min && compareVersions(foundry, min) < 0) return false;
  if (max) {
    const depth = parts(max).length;
    if (compareVersions(parts(foundry).slice(0, depth).join('.'), max) > 0) return false;
  }
  return true;
}

/** Whether the author has tried a version on this Foundry generation or a later one. */
export const isVerified = ({ verified }, foundry) => !!verified && Number(parts(verified)[0]) >= Number(parts(foundry)[0]);

const plain = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** Read the versions a package page on foundryvtt.com lists, newest first. */
export function parsePackagePage(html) {
  const found = [];
  for (const block of html.split(/<li class="package-version/).slice(1)) {
    const item = block.split('</li>')[0];
    const version = plain(item.match(/<h4[^>]*>([\s\S]*?)<\/h4>/)?.[1] ?? '').replace(/^Version\s+/i, '');
    const range = plain(item.match(/<span class="tag fromver"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '');
    const manifest = item.match(/href="([^"]+)"[^>]*title="Manifest Installation URL"/)?.[1]?.replace(/&amp;/g, '&') ?? null;
    if (!version) continue;
    const [, min, , max] = range.match(/Version\s+([\w.]+)\s*(\+|-\s*([\w.]+))?/i) ?? [];
    found.push({ version, min: min ?? null, max: max ?? null, verified: range.match(/Verified\s+([\w.]+)/i)?.[1] ?? null, manifest });
  }
  return found.sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * What versions of each package exist. The package's own manifest answers most questions; its page on
 * foundryvtt.com is read only when that is not enough, one page per `gap`, as the site's robots.txt asks.
 */
export class Catalog {
  #pages = new Map();
  #turn = Promise.resolve();
  #last = 0;
  #sorted = new Map();

  constructor({ file, fetch: get = fetch, gap = 4000 }) {
    Object.assign(this, { file, get, gap, data: {} });
  }

  async load() { this.data = (await readJson(this.file)) ?? {}; }

  async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.data));
    await move(tmp, this.file);
  }

  async #fetch(url) {
    if (!/^https?:/i.test(url)) throw new Error('That is not a web address.');
    return this.get(url, { signal: AbortSignal.timeout(20000) });
  }

  /** Read a manifest and note the version it describes. */
  async manifest(id, url) {
    const res = await this.#fetch(url);
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    const json = JSON.parse((await res.text()).replace(/^\uFEFF/, ''));
    if (!json.version) throw new Error('The manifest has no version.');
    const { version, min, max, verified, protected: paid } = describe(id, json);
    return { version, min, max, verified, protected: paid, manifest: url, download: json.download || null };
  }

  /** Read a package page now, or in turn when `wait` is set. */
  page(id, { wait = false, maxAge = DAY } = {}) {
    const known = this.data[id]?.page;
    if (known && Date.now() - known.at < maxAge) return Promise.resolve(known.list);
    if (!this.#pages.has(id)) {
      const read = async () => {
        this.#last = Date.now();
        const res = await this.#fetch(PAGE(id));
        if (!res.ok && res.status !== 404) throw new Error(`foundryvtt.com answered ${res.status}`);
        const list = res.ok ? parsePackagePage(await res.text()) : [];
        (this.data[id] ??= {}).page = { at: Date.now(), list };
        this.#sorted.delete(id);
        await this.save();
        return list;
      };
      const inTurn = () => {
        const next = this.#turn.then(async () => {
          const left = this.#last + this.gap - Date.now();
          if (left > 0) await new Promise((r) => setTimeout(r, left));
          return read();
        });
        this.#turn = next.catch(() => {});
        return next;
      };
      this.#pages.set(id, (wait ? inTurn() : read()).finally(() => this.#pages.delete(id)));
    }
    return this.#pages.get(id);
  }

  /** Every version heard of so far, newest first. */
  versions(id) {
    if (this.#sorted.has(id)) return this.#sorted.get(id);
    const { page, latest } = this.data[id] ?? {};
    const list = [...(page?.list ?? [])];
    if (latest) {
      const at = list.findIndex((e) => sameVersion(e.version, latest.version));
      if (at < 0) list.push(latest); else list[at] = { ...list[at], ...latest };
    }
    list.sort((a, b) => compareVersions(b.version, a.version));
    this.#sorted.set(id, list);
    return list;
  }

  best(id, foundry) { return this.versions(id).find((e) => fits(e, foundry)) ?? null; }

  /** Look for new versions of `items` ({ id, version, manifest, foundry: [versions in use] }). */
  async check(items, { onStep = () => {}, maxAge = DAY, stopped = () => false } = {}) {
    const due = items.filter((i) => !(Date.now() - (this.data[i.id]?.checked ?? 0) < maxAge));
    let done = 0;
    onStep(done, due.length);
    const queue = [...due];
    const slow = [];
    const worker = async () => {
      for (let item = queue.shift(); item && !stopped(); item = queue.shift()) {
        const note = (this.data[item.id] ??= {});
        let entry = null;
        if (item.manifest) entry = await this.manifest(item.id, item.manifest).catch(() => null);
        if (entry) { note.latest = entry; this.#sorted.delete(item.id); }
        // A manifest link that names its own version never changes, so it cannot tell of a newer one.
        const fixed = entry && item.manifest.includes(entry.version);
        if (!entry || fixed || !item.foundry.every((f) => fits(entry, f))) slow.push(item);
        else { note.checked = Date.now(); onStep(++done, due.length); }
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    await this.save();
    for (const item of slow) {
      if (stopped()) break;
      if (await this.page(item.id, { wait: true, maxAge }).then(() => true, () => false)) this.data[item.id].checked = Date.now();
      onStep(++done, due.length);
    }
    await this.save();
  }
}
