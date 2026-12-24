import fs from 'node:fs/promises';
import path from 'node:path';
import { move } from './files.js';

const EMPTY = { layout: 'stage', root: null, selected: null, versions: [], instances: [], playsets: [], dismissed: [] };

/** The manager's own records, kept in one JSON file and written by replacing it whole. */
export class Store {
  #queue = Promise.resolve();

  static async open(file) {
    const store = new Store();
    store.file = file;
    store.data = structuredClone(EMPTY);
    let text = null;
    try { text = await fs.readFile(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (text !== null) {
      try { Object.assign(store.data, JSON.parse(text)); } catch {
        await fs.copyFile(file, `${file}.unreadable`);
      }
    }
    store.data.instances = store.data.instances.map((i) => ({ playsets: {}, versions: {}, applied: {}, ...i }));
    return store;
  }

  save() {
    this.#queue = this.#queue.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(this.data, null, 2));
      await move(tmp, this.file);
    });
    return this.#queue;
  }
}
