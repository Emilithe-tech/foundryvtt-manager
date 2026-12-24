import { artOf, btn, esc, find, img, menu, option, plural, tile, worldArt } from './html.js';
import { icon } from './icons.js';

/** What is open and typed on the playset, module and update pages. */
export const look = { playset: null, adding: false, find: '', add: '', updates: '', from: '', show: '', rest: false, open: null, versions: {} };

const has = (text, words) => text.toLowerCase().includes(words.trim().toLowerCase());
const arg = (...parts) => JSON.stringify(parts);
const byTitle = (a, b) => a.title.localeCompare(b.title);
const generation = (state, id) => state.instances.find((i) => i.id === id)?.generation;
const tested = (update) => (update.verified === null ? '' : update.verified ? `Tested on ${parseInt(update.verified, 10)}` : 'Not tested');

/** Updates on offer, one entry for each package and version. Modules held at a version are left out. */
export function updates(state, on = '') {
  const rows = new Map();
  for (const p of state.packages) for (const u of p.uses) {
    if (!u.update || u.held || (on && String(generation(state, u.instance)) !== on)) continue;
    const key = `${p.id} ${u.update.version}`;
    const row = rows.get(key) ?? { ...p, to: u.update, from: new Set(), uses: [] };
    row.from.add(u.version);
    row.uses.push(u.instance);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => (a.kind === b.kind ? byTitle(a, b) : a.kind === 'systems' ? -1 : 1));
}
const ready = (rows) => rows.filter((r) => !r.to.protected && r.to.verified === null);
const job = (r, only) => ({ kind: r.kind, id: r.id, version: r.to.version, instances: only ?? r.uses });
const updateButton = (rows, label, cls = 'main') => (rows.length ? btn('update', label, { cls, ico: 'up', arg: JSON.stringify(rows.map((r) => job(r))) }) : '');
const pill = (list, version, note = '') => `<button type="button" class="pill" data-act="update" data-arg="${esc(JSON.stringify(list))}" aria-label="Update to ${esc(version)}"${note ? ` title="${esc(note)}"` : ''}>${icon('up', 16)}${esc(version)}</button>`;
const versionButton = (label, what, off = false) => `<button type="button" class="version" data-act="pickVersion" data-arg="${esc(JSON.stringify(what))}"${off ? ' disabled' : ''}><span>${esc(label)}</span>${icon('down', 16)}</button>`;
const busy = (i) => i.status !== 'stopped' || !!i.job;

const packageOf = (state, id) => state.packages.find((p) => p.id === id) ?? { kind: 'modules', id, title: id, uses: [], best: {} };
export const playsetOf = (state, i) => state.playsets.find((p) => p.id === i.playsets[i.world]) ?? null;
const worldsWith = (state, id) => state.instances.flatMap((i) => i.worlds.filter((w) => i.playsets[w.id] === id).map((w) => ({ i, w })));

/** Modules that something in `ids` asks for and that are not in it. */
function needed(state, ids) {
  const out = new Map();
  for (const id of ids) for (const i of state.instances) {
    const m = i.modules.find((x) => x.id === id);
    for (const r of m?.requires ?? []) if (!ids.includes(r)) out.set(r, m.title);
  }
  return [...out];
}

/** Modules on this computer that can be added. */
function shelf(state, ids, act, target, runs = () => true) {
  const list = state.packages.filter((p) => p.kind === 'modules' && !ids.includes(p.id) && runs(p));
  const hits = list.filter((p) => has(p.title, look.add));
  return `<section class="adder" aria-label="Library"><h2>Library</h2>${find('add', look.add, `Search ${plural(list.length, 'module')}`)}<div class="rows" data-scroll="adder">${hits.map((p) => `<div class="pack">${tile(p.id, p.title)}<strong>${esc(p.title)}</strong>${btn(act, '', { cls: 'bare', ico: 'plus', arg: arg(target, [p.id]), name: `Add ${p.title}` })}</div>`).join('') || '<p class="none">No match</p>'}</div></section>`;
}

const need = (state, ids, playset) => needed(state, ids).map(([id, by]) => `<div class="pack need">${tile(id, packageOf(state, id).title)}<strong>${esc(packageOf(state, id).title)}<small>Needed by ${esc(by)}</small></strong>${btn('addToPlayset', 'Add', { ico: 'plus', arg: arg(playset, [id]) })}</div>`).join('');

function playsetRow(state, playset, id, using) {
  const p = packageOf(state, id);
  const uses = using.length ? p.uses.filter((u) => using.includes(u.instance)) : p.uses;
  const versions = [...new Set(uses.map((u) => u.version))];
  const pin = playset.modules[id];
  const label = pin ? `Only ${pin}` : versions.length > 1 ? `${versions.length} versions` : versions[0] || 'Newest';
  const due = uses.filter((u) => using.includes(u.instance) && u.update && !u.update.protected);
  const to = due[0]?.update;
  const list = [{ kind: 'modules', id, version: to?.version, instances: due.filter((u) => u.update.version === to.version).map((u) => u.instance), ...(pin ? { pin: playset.id } : {}) }];
  return `<div class="pack">${tile(id, p.title)}<strong>${esc(p.title)}</strong>${versionButton(label, ['modules', id, { playset: playset.id }])}<span class="due">${to ? pill(list, to.version, tested(to)) : ''}</span>${btn('takeFromPlayset', '', { cls: 'bare', ico: 'x', arg: arg(playset.id, id), name: `Remove ${p.title}` })}</div>`;
}

export function playsetsPage(state) {
  const bench = state.layout === 'bench';
  const shown = state.playsets.filter((p) => !bench || has(p.name, look.find));
  const p = state.playsets.find((x) => x.id === look.playset) ?? shown[0] ?? null;
  const list = shown.map((x) => {
    const used = worldsWith(state, x.id);
    return `<button type="button" class="set${x === p ? ' on' : ''}" data-act="openPlayset" data-arg="${x.id}"${x === p ? ' aria-current="true"' : ''}><b>${esc(x.name)}</b><span>${Object.keys(x.modules).length}</span>${used.length ? `<i>${used.slice(0, 3).map(({ i, w }) => `<img src="${esc(worldArt(i, w))}" alt="${esc(w.title)}" title="${esc(`${w.title} in ${i.name}`)}">`).join('')}${used.length > 3 ? `<small>${used.length - 3} more</small>` : ''}</i>` : ''}</button>`;
  }).join('');
  const add = btn('newPlayset', '', { cls: bench ? 'add' : 'bare', ico: 'plus', name: 'New playset' });
  const side = `<nav class="sets" aria-label="Playsets">${bench ? `<div class="row">${find('find', look.find, 'Search playsets')}${add}</div>` : `<div class="row"><h1>Playsets</h1>${add}</div>`}<div class="list" data-scroll="sets">${list}</div></nav>`;
  if (!p) return `<div class="playsets">${side}<section class="sheet empty">${btn('newPlayset', 'New playset', { cls: 'main', ico: 'plus' })}</section></div>`;
  const ids = Object.keys(p.modules);
  const using = [...new Set(worldsWith(state, p.id).map(({ i }) => i.id))];
  const rows = [...ids].sort((a, b) => packageOf(state, a).title.localeCompare(packageOf(state, b).title)).map((id) => playsetRow(state, p, id, using)).join('');
  return `<div class="playsets${look.adding ? ' adding' : ''}">${side}<section class="sheet"><header><input class="title" id="playset-name" data-local="playset-name" data-arg="${p.id}" value="${esc(p.name)}" maxlength="80" aria-label="Name" autocomplete="off">${look.adding ? btn('adding', 'Done', { cls: 'strong' }) : btn('duplicatePlayset', 'Duplicate', { arg: p.id }) + btn('removePlayset', 'Remove', { arg: p.id }) + btn('adding', 'Add modules', { cls: 'strong', ico: 'plus' })}</header>
  <div class="rows" data-scroll="sheet">${need(state, ids, p.id)}${rows || '<p class="none">No modules yet</p>'}</div></section>${look.adding ? shelf(state, ids, 'addToPlayset', p.id) : ''}</div>`;
}

/** The modules an instance uses in its world, with a version for each. */
export function instanceModules(state, i, { adder = look.adding, toggle = true } = {}) {
  const playset = playsetOf(state, i);
  const ids = playset ? Object.keys(playset.modules) : i.modules.map((m) => m.id);
  const off = busy(i);
  const due = updates({ ...state, packages: state.packages.filter((p) => p.kind === 'modules' && ids.includes(p.id)).map((p) => ({ ...p, uses: p.uses.filter((u) => u.instance === i.id) })) });
  const rows = ids.map((id) => ({ id, p: packageOf(state, id) })).sort((a, b) => a.p.title.localeCompare(b.p.title)).map(({ id, p }) => {
    const u = p.uses.find((x) => x.instance === i.id);
    const update = u?.update && !u.update.protected ? pill([{ kind: 'modules', id, version: u.update.version, instances: [i.id], own: !!u.held }], u.update.version, tested(u.update)) : '';
    const version = u?.own ? `<span class="version own">${esc(u.version || 'Yours')}</span>` : versionButton(i.versions[id] ? `Only ${i.versions[id]}` : u?.version || playset?.modules[id] || 'Newest', ['modules', id, { instance: i.id }], off);
    return `<div class="pack">${tile(id, p.title)}<strong>${esc(p.title)}</strong>${version}<span class="due">${update}</span>${playset ? btn('takeFromPlayset', '', { cls: 'bare', ico: 'x', arg: arg(playset.id, id), name: `Remove ${p.title}` }) : ''}</div>`;
  }).join('');
  const fine = ready(due);
  return `<div class="using${adder ? ' adding' : ''}"><section><header><h2>${plural(ids.length, 'module')}</h2>${fine.length ? updateButton(fine, `Update ${fine.length}`, 'strong') : ''}${toggle ? btn('adding', adder ? 'Done' : 'Add modules', { ico: adder ? '' : 'plus' }) : ''}</header><div class="rows" data-scroll="using">${playset ? need(state, ids, playset.id) : ''}${rows || '<p class="none">No modules yet</p>'}</div></section>${adder ? shelf(state, ids, playset ? 'addToPlayset' : 'addModules', playset?.id ?? i.id, (p) => !!playset || p.uses.some((u) => u.instance !== i.id && runsOn(state, u.instance, p.id, i.generation))) : ''}</div>`;
}

const runsOn = (state, instance, id, on) => {
  const m = state.instances.find((i) => i.id === instance).modules.find((x) => x.id === id);
  return !!m && (!m.min || parseInt(m.min, 10) <= on) && (!m.max || parseInt(m.max, 10) >= on);
};

// Updates

const generations = (state) => [...new Set(state.instances.map((i) => i.generation).filter(Boolean))].sort((a, b) => b - a);
const checking = (state) => {
  if (state.working) return `<span class="status" role="status">${esc(state.working)}</span>`;
  if (state.checking) return `<span class="status" role="status"><progress max="${state.checking.total || 1}" value="${state.checking.done}" aria-label="Checking"></progress>Checking</span>`;
  return btn('checkUpdates', '', { cls: 'round', ico: 'again', name: 'Check again' });
};
const users = (state, ids) => `<span class="users">${ids.slice(0, 3).map((id) => state.instances.find((i) => i.id === id)).map((i) => `<img src="${esc(artOf(i))}" alt="${esc(i.name)}" title="${esc(i.name)}">`).join('')}${ids.length > 3 ? `<small>${ids.length - 3} more</small>` : ''}</span>`;

export function updatesPage(state) {
  return state.layout === 'bench' ? updatesTable(state) : updatesList(state);
}

function updatesList(state) {
  const gens = generations(state);
  const rows = updates(state, look.from);
  const fine = ready(rows);
  const listed = new Set(rows.map((r) => r.id));
  const rest = state.packages.filter((p) => !listed.has(p.id) && p.uses.some((u) => !look.from || String(generation(state, u.instance)) === look.from));
  const line = (r) => `<div class="update">${tile(r.id, r.title)}<strong>${esc(r.title)}${tested(r.to) ? `<small>${tested(r.to)}</small>` : ''}</strong><span>${esc([...r.from].join(', '))}</span>${icon('right', 18)}<b>${esc(r.to.version)}</b>${users(state, r.uses)}${r.to.protected ? '<span class="paid">Update in Foundry</span>' : btn('update', 'Update', { arg: JSON.stringify([job(r)]), off: !!state.working })}</div>`;
  const quiet = (p) => `<div class="update">${tile(p.id, p.title)}<strong>${esc(p.title)}</strong><span>${esc([...new Set(p.uses.map((u) => u.version))].join(', '))}</span>${users(state, p.uses.map((u) => u.instance))}</div>`;
  return `<header class="head"><h1>${rows.length ? plural(rows.length, 'update') : state.checking ? 'Updates' : 'Up to date'}</h1>${checking(state)}${gens.length > 1 ? menu('from', 'Foundry version', option('', 'Every Foundry', look.from) + gens.map((g) => option(g, `For Foundry ${g}`, look.from)).join('')) : ''}${state.working ? '' : updateButton(fine, fine.length === rows.length ? 'Update all' : `Update ${fine.length}`)}</header>
  ${rows.length ? `<div class="update heads" aria-hidden="true"><span></span><span></span><span>Installed</span><span></span><span>Newest</span><span>Used by</span></div>${rows.map(line).join('')}` : ''}
  <button type="button" class="line" data-act="restOfPackages" aria-expanded="${look.rest}"><span>${rest.length} up to date</span>${icon(look.rest ? 'down' : 'right', 21)}</button>${look.rest ? `<div class="quiet">${rest.map(quiet).join('')}</div>` : ''}`;
}

function updatesTable(state) {
  const gens = generations(state);
  const all = updates(state);
  const fine = ready(all);
  const due = new Set(all.map((r) => r.id));
  const shown = state.packages.filter((p) => has(p.title, look.updates) && (!look.show || (look.show === 'due' ? due.has(p.id) : p.kind === look.show)));
  const cell = (p, g) => {
    const uses = p.uses.filter((u) => generation(state, u.instance) === g);
    const best = p.best[g];
    if (uses.length && uses.every((u) => u.own)) return `<span>${esc(uses[0].version)}</span>`;
    const old = uses.filter((u) => u.update && !u.held);
    if (old.length && !old[0].update.protected) return pill([{ kind: p.kind, id: p.id, version: old[0].update.version, instances: old.map((u) => u.instance) }], old[0].update.version, tested(old[0].update));
    if (!best) return `<span>${uses.length ? esc(uses[0].version) : p.seen ? 'None yet' : ''}</span>`;
    if (old.length) return `<span title="Update in Foundry">${esc(best.version)}</span>`;
    return uses.length ? `<span class="ok">${esc(uses[0].held ? uses[0].version : best.version)}${icon('check', 17)}</span>` : `<span>${esc(best.version)}</span>`;
  };
  const table = (kind, title) => {
    const list = shown.filter((p) => p.kind === kind);
    return list.length ? `<div class="grid heads g${Math.min(gens.length, 3)}"><span>${title}</span>${gens.slice(0, 3).map((g) => `<span>Newest for ${g}</span>`).join('')}<span>Used by</span></div>${list.map((p) => `<div class="grid g${Math.min(gens.length, 3)}${p.id === look.open ? ' on' : ''}"><button type="button" class="open" data-act="openPackage" data-arg="${esc(p.id)}">${tile(p.id, p.title)}<strong>${esc(p.title)}</strong></button>${gens.slice(0, 3).map((g) => cell(p, g)).join('')}<span>${plural(p.uses.length, 'instance')}</span>${icon('right', 18)}</div>`).join('')}` : '';
  };
  const p = state.packages.find((x) => x.id === look.open);
  return `<div class="updates${p ? ' open' : ''}"><section class="table" data-scroll="table"><header class="head"><h1>Updates</h1>${checking(state)}${find('updates', look.updates, 'Search')}${menu('show', 'Show', [['', 'Everything'], ['due', 'With updates'], ['systems', 'Game systems'], ['modules', 'Modules']].map(([v, l]) => option(v, l, look.show)).join(''))}${state.working ? '' : updateButton(fine, `Update ${fine.length === all.length ? 'all ' : ''}${fine.length}`)}</header>${table('systems', 'Game systems')}${table('modules', 'Modules')}${shown.length ? '' : '<p class="none">No match</p>'}</section>${p ? detail(state, p, all) : ''}</div>`;
}

const range = (v) => {
  const [min, max] = [parseInt(v.min, 10), parseInt(v.max, 10)];
  return min && max && max > min ? `Foundry ${min} to ${max}` : max && max === min ? `Foundry ${min}` : min ? `Foundry ${min}+` : max ? `Foundry up to ${max}` : '';
};

function detail(state, p, all) {
  const rows = all.filter((r) => r.id === p.id && !r.to.protected);
  const known = look.versions[p.id];
  const versions = !known ? '<p class="none">Loading</p>' : known.list.map((v) => `<div class="edition"><b>${esc(v.version)}</b><span>${range(v)}</span>${v.here ? `<i role="img" aria-label="On this computer">${icon('check', 19)}</i>` : v.protected ? '' : btn('keepVersion', '', { cls: 'bare', ico: 'get', arg: arg(p.kind, p.id, v.version), name: `Download ${v.version}`, off: !!state.working })}</div>`).join('') || '<p class="none">None listed</p>';
  return `<aside class="about" data-scroll="about" aria-label="${esc(p.title)}"><header>${tile(p.id, p.title)}<h2>${esc(p.title)}</h2>${btn('openPackage', '', { cls: 'bare', ico: 'x', name: 'Close' })}</header>${state.working ? `<span class="btn main busy" role="status">${esc(state.working)}</span>` : rows.map((r) => updateButton([r], `Update to ${r.to.version}`)).join('')}
  <h3>Used by</h3>${p.uses.map((u) => { const i = state.instances.find((x) => x.id === u.instance); return `<div class="user">${img(artOf(i))}<strong>${esc(i.name)}</strong>${u.own ? `<span class="version own">${esc(u.version)}</span>` : versionButton(u.version, [p.kind, p.id, { instance: i.id }], busy(i))}</div>`; }).join('')}
  <h3>Versions</h3>${versions}</aside>`;
}

/** What is in the version drop-down. */
export function versionMenu(state, kind, id, { instance, playset }) {
  const known = look.versions[id];
  const i = state.instances.find((x) => x.id === instance);
  const set = i ? playsetOf(state, i) : state.playsets.find((x) => x.id === playset);
  const have = i?.[kind].find((m) => m.id === id)?.version;
  const now = i ? have : set?.modules[id];
  const gens = i ? [i.generation] : [...new Set(worldsWith(state, playset).map((x) => x.i.generation))];
  const choice = (version, label, note, on, ico = '') => `<button type="button" data-act="setVersion" data-arg="${esc(arg(kind, id, { instance, playset }, version))}"${on ? ' aria-current="true"' : ''}><b>${esc(label)}</b><span>${note}</span><i>${on ? icon('check', 18) : ico ? icon(ico, 18) : ''}</i></button>`;
  let out = '';
  if (!i) out += choice('', 'Any version', '', !now);
  else if (kind === 'modules' && i.versions[id]) out += choice('', set ? 'Same as playset' : 'Newest', '', false);
  if (!known) return `${out}<p>Loading</p>`;
  const from = known.list.findIndex((v) => v.version === have);
  const list = known.list.filter((v, n) => v.version === now || ((!gens.length || gens.some((g) => v.runs.includes(g))) && (!v.protected || v.here) && (kind === 'modules' || from < 0 || n <= from)));
  return out + (list.map((v) => choice(v.version, v.version, range(v), v.version === now, v.here ? '' : 'get')).join('') || '<p>None listed</p>') + (known.failed ? '<p>foundryvtt.com did not answer.</p>' : '');
}
