// Reads or sets which modules a world has turned on. Runs in its own process with the database
// library of the Foundry version that is about to open the world: node world-modules.cjs <main.js> <settings folder>
const { createRequire } = require('node:module');

const KEY = 'core.moduleConfiguration';
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const newId = () => Array.from(require('node:crypto').randomBytes(16), (b) => letters[b % letters.length]).join('');

async function main([main, folder], wanted) {
  const { ClassicLevel } = createRequire(main)('classic-level');
  const db = new ClassicLevel(folder, { keyEncoding: 'utf8', valueEncoding: 'json', createIfMissing: false });
  await db.open();
  try {
    let found = null;
    for await (const [key, doc] of db.iterator()) if (doc?.key === KEY) { found = { key, doc }; break; }
    const now = found ? (typeof found.doc.value === 'string' ? JSON.parse(found.doc.value) : found.doc.value) : {};
    if (wanted) {
      const on = new Set(wanted.on);
      const next = Object.fromEntries([...new Set([...Object.keys(now), ...on])].map((id) => [id, on.has(id)]));
      const id = found?.doc._id ?? newId();
      const doc = found ? { ...found.doc, value: JSON.stringify(next) } : { key: KEY, value: JSON.stringify(next), _id: id, user: null };
      if (doc._stats) doc._stats = { ...doc._stats, modifiedTime: Date.now() };
      await db.put(found?.key ?? `!settings!${id}`, doc, { sync: true });
    }
    return { on: Object.keys(now).filter((id) => now[id]) };
  } finally { await db.close(); }
}

let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  main(process.argv.slice(2), input.trim() ? JSON.parse(input) : null)
    .then((out) => process.stdout.write(JSON.stringify(out)), (err) => { process.stderr.write(`${err.cause?.message ?? err.message}\n`); process.exitCode = 1; });
});
