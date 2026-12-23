import { icon } from './icons.js';

const root = document.getElementById('root');
const askBox = document.getElementById('ask');
const noticeBox = document.getElementById('notice');
const mac = window.fvm.platform === 'darwin';

let state = null;
let view = 'home';
let draft = null;
let search = '';
let found = null;
let link = null;
let busy = false;
let shown = '';
let lib = { search: '', from: '' };

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const picked = () => state.instances.find((i) => i.id === state.selected) ?? null;
const bench = () => state.layout === 'bench';
const worldOf = (i) => i.worlds.find((w) => w.id === i.world) ?? null;
const systemOf = (i) => worldOf(i)?.systemTitle || (i.worlds.length === 1 ? '1 world' : i.worlds.length ? `${i.worlds.length} worlds` : 'No worlds yet');
const artOf = (i) => (i.hasPicture ? `fvm://picture/${i.id}?${i.pictureKey}` : `./art/${i.art}.jpg`);
const img = (src, cls = '') => `<img class="${cls}" src="${esc(src)}" alt="">`;
const btn = (act, label, { cls = '', ico = '', arg = '', off = false, name = '' } = {}) =>
  `<button type="button" class="btn ${cls}" data-act="${act}" data-arg="${esc(arg)}"${off ? ' disabled' : ''}${name ? ` aria-label="${esc(name)}"` : ''}>${ico ? icon(ico, 19) : ''}${esc(label)}</button>`;
const option = (value, label, on) => `<option value="${esc(value)}"${String(value) === String(on ?? '') ? ' selected' : ''}>${esc(label)}</option>`;

async function call(action, ...args) {
  const { value, error } = await window.fvm.call(action, ...args);
  if (error) { say(error); throw new Error(error); }
  return value;
}

function say(text) {
  const [first, ...rest] = text.split('\n');
  noticeBox.innerHTML = `<div><strong>${esc(first)}</strong>${rest.length ? `<pre>${esc(rest.join('\n'))}</pre>` : ''}</div><button type="button" class="square" aria-label="Close">${icon('x', 18)}</button>`;
  noticeBox.hidden = false;
  noticeBox.querySelector('button').onclick = () => { noticeBox.hidden = true; };
}

function ask(title, body, yes, danger = false) {
  return new Promise((resolve) => {
    askBox.innerHTML = `<h2>${esc(title)}</h2><p>${esc(body)}</p><div class="row"><button type="button" class="btn main${danger ? ' danger' : ''}" value="yes">${esc(yes)}</button><button type="button" class="btn" value="">Cancel</button></div>`;
    askBox.onclick = (e) => { const b = e.target.closest('button'); if (b) askBox.close(b.value); };
    askBox.onclose = () => resolve(askBox.returnValue === 'yes');
    askBox.returnValue = '';
    askBox.showModal();
  });
}

// Shared pieces

const versionOptions = (on) => state.versions.map((v) => option(v.id, v.missing ? `${v.version}, missing` : v.version, on)).join('');
const worldOptions = (i, on) => option('', 'None', on) + i.worlds.map((w) => option(w.id, w.title, on)).join('');
const WHO = [['me', 'Only you'], ['players', 'Players']];

const picker = (key, label, options, off) => `<label class="pick"><span>${label}</span><select id="pick-${key}" data-pick="${key}"${off ? ' disabled' : ''}>${options}</select>${icon('down', 18)}</label>`;
const pickers = (i) => {
  const off = i.status !== 'stopped' || !!i.job;
  return picker('versionId', 'Foundry', versionOptions(i.versionId), off)
    + picker('world', 'World', worldOptions(i, i.world), off)
    + picker('who', 'Who can join', WHO.map(([v, l]) => option(v, l, i.who)).join(''), off);
};

function playButtons(i) {
  if (i.job) return `<span class="btn main busy" role="status">${esc(i.job)}</span>`;
  if (i.status === 'starting') return '<span class="btn main busy" role="status">Starting</span>' + btn('stop', 'Stop', { ico: 'stop', arg: i.id });
  if (i.status === 'stopping') return '<span class="btn main busy" role="status">Stopping</span>';
  if (i.status === 'running') return btn('open', 'Open', { cls: 'main', ico: 'open', arg: i.id }) + btn('stop', 'Stop', { ico: 'stop', arg: i.id });
  return btn('play', 'Play', { cls: 'main', ico: 'play', arg: i.id });
}

const running = (i) => (i.status === 'running' ? '<span class="dot" role="img" aria-label="Running"></span>' : '');
const instanceRows = () => state.instances
  .filter((i) => !bench() || i.name.toLowerCase().includes(search.toLowerCase()))
  .map((i) => `<button type="button" class="inst${i.id === state.selected && (view === 'home' || view === 'edit') ? ' on' : ''}" data-act="select" data-arg="${i.id}"${i.id === state.selected ? ' aria-current="true"' : ''}>${img(artOf(i))}<span class="name">${esc(i.name)}<small>${esc(systemOf(i))}</small></span><span class="ver">${running(i)}${i.generation ?? ''}</span></button>`)
  .join('');

const played = (i) => {
  if (!i.lastPlayed) return '';
  const d = new Date(i.lastPlayed);
  return `, last played ${d.toDateString() === new Date().toDateString() ? 'today' : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
};

// Pages both layouts share

const row = (label, inner) => `<div class="field"><span class="label">${label}</span>${inner}</div>`;
const field = (key, label, value, extra = '') => `<label class="field"><span class="label">${label}</span><input id="f-${key}" data-field="${key}" value="${esc(value)}" ${extra}></label>`;
const choice = (key, label, options) => `<label class="field"><span class="label">${label}</span><select id="f-${key}" data-field="${key}">${options}</select>${icon('down', 20)}</label>`;
const radios = (key, label, list, on) => `<div class="field" role="radiogroup" aria-label="${label}"><span class="label">${label}</span>${list.map(([v, l]) => `<label class="radio"><input type="radio" id="f-${key}-${v}" name="${key}" data-field="${key}" value="${v}"${v === on ? ' checked' : ''}>${l}</label>`).join('')}</div>`;

function form() {
  const d = draft;
  const editing = view === 'edit';
  const from = state.instances.find((i) => i.id === d.from);
  let out = field('name', 'Name', d.name, 'maxlength="80" autocomplete="off"');
  if (!editing) {
    const sources = [['copy', 'Copy one'], ['empty', 'Start empty'], ['folder', 'Use a folder']].filter(([v]) => v !== 'copy' || state.instances.some((i) => i.worlds.length));
    out += radios('source', 'World', sources, d.source);
    if (d.source === 'copy') {
      out += choice('from', 'Copy from', state.instances.filter((i) => i.worlds.length).map((i) => option(i.id, i.name, d.from)).join(''));
      out += choice('world', 'Which world', (from?.worlds ?? []).map((w) => option(w.id, w.core ? `${w.title} (${w.core})` : w.title, d.world)).join(''));
      out += radios('modules', 'Modules', [['yes', `Copy all ${from?.modules.length ?? 0}`], ['no', 'None']], d.modules);
    }
    if (d.source === 'folder') out += row('Folder', `<button type="button" class="value" data-act="pickFolder"><span>${esc(d.folder || 'Choose')}</span>${icon('right', 20)}</button>`) + (d.found ? row('Found', `<span class="value">${plural(d.found.worlds, 'world')}, ${plural(d.found.modules, 'module')}</span>`) : '');
  }
  out += choice('versionId', 'Foundry', versionOptions(d.versionId));
  out += radios('who', 'Who can join', WHO, d.who);
  out += field('port', 'Port', d.port, 'inputmode="numeric" maxlength="5"');
  if (editing) out += row('Data folder', `<button type="button" class="value" data-act="showFolder"><span>${esc(picked().dataPath)}</span>${icon('right', 20)}</button>`);
  const working = busy ? `<span class="btn main busy" role="status">${esc(state.creating ?? 'Working')}</span>` : btn(editing ? 'saveEdit' : 'create', editing ? 'Save' : 'Create instance', { cls: 'main' });
  return `<div class="form">${out}<div class="row">${working}${btn('home', 'Cancel', { off: busy })}${editing ? `<span class="gap"></span>${btn('remove', 'Remove', { ico: 'x', off: busy })}` : ''}</div></div>`;
}

const channelName = (r) => (r.channel && r.channel !== 'stable' ? `, ${r.channel}` : '');

const ARTS = ['otari', 'nether', 'vault', 'veil', 'forest', 'space', 'cave', 'spark', 'war'];
const worldArt = (i, w) => (w.hasPicture ? `fvm://picture/${i.id}/${encodeURIComponent(w.id)}` : `./art/${ARTS[[...w.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % ARTS.length]}.jpg`);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function libraryPage() {
  const from = state.instances.filter((i) => !lib.from || i.id === lib.from);
  const has = (...words) => words.join(' ').toLowerCase().includes(lib.search.trim().toLowerCase());
  const several = from.length > 1;
  const worlds = from.flatMap((i) => i.worlds.map((w) => ({ i, w }))).filter(({ i, w }) => has(w.title, w.systemTitle, i.name))
    .sort((a, b) => a.w.title.localeCompare(b.w.title));
  const modules = new Map();
  for (const i of from) for (const m of i.modules) {
    const entry = modules.get(m.id) ?? { title: m.title, versions: new Set(), users: [] };
    if (m.version) entry.versions.add(m.version);
    entry.users.push(i);
    modules.set(m.id, entry);
  }
  const mods = [...modules.values()].filter((m) => has(m.title)).sort((a, b) => a.title.localeCompare(b.title));
  const only = state.instances.find((i) => i.id === lib.from);
  const others = new Map();
  if (only) for (const i of state.instances) for (const m of i.modules) if (!only.modules.some((x) => x.id === m.id) && !others.has(m.id)) others.set(m.id, m);
  const fits = (m) => (!m.min || m.min <= only.generation) && (!m.max || m.max >= only.generation);
  const extra = [...others.values()].filter((m) => has(m.title)).sort((a, b) => a.title.localeCompare(b.title));
  const ready = extra.filter(fits);
  const locked = only && (only.status !== 'stopped' || !!only.job);
  const more = extra.length ? `<header class="more"><h3>In other instances</h3>${only.job ? `<span class="btn busy" role="status">${esc(only.job)}</span>` : ready.length ? btn('addModules', `Add all ${ready.length} for ${only.generation}`, { ico: 'plus', arg: JSON.stringify(ready.map((m) => m.id)), off: locked }) : ''}</header>${extra.map((m) => `<div class="mod"><span>${esc(m.title)}</span><span>${fits(m) ? esc(m.version) : `Not for ${only.generation}`}</span>${btn('addModules', '', { cls: 'go', ico: 'plus', arg: JSON.stringify([m.id]), name: `Add ${m.title}`, off: locked || !fits(m) })}</div>`).join('')}` : '';
  const live = (i, w) => i.status === 'running' && i.world === w.id;
  const none = (n) => (n ? '' : `<p class="none">${lib.search ? 'No match' : 'None yet'}</p>`);
  return `<header class="head"><h1>Library</h1><label class="find">${icon('search', 18)}<input id="lib-search" data-local="lib-search" value="${esc(lib.search)}" placeholder="Search" aria-label="Search the library"></label>${state.instances.length > 1 ? `<label class="menu"><select id="lib-from" data-local="lib-from" aria-label="Instance">${option('', 'All instances', lib.from)}${state.instances.map((i) => option(i.id, i.name, lib.from)).join('')}</select>${icon('down', 17)}</label>` : ''}</header>
  <div class="shelves"><section aria-label="Worlds"><h2>${plural(worlds.length, 'world')}</h2><div class="shelf" data-scroll="worlds">${worlds.map(({ i, w }) => `<div class="world"><button type="button" data-act="openWorld" data-arg="${esc(JSON.stringify([i.id, w.id]))}"><img src="${esc(worldArt(i, w))}" alt="" loading="lazy"><span class="name">${esc(w.title)}<small>${esc(w.systemTitle)}${several ? ` in ${esc(i.name)}` : ''}</small></span><span class="ver">${live(i, w) ? '<span class="dot" role="img" aria-label="Running"></span>' : ''}${parseInt(w.core, 10) || ''}</span></button>${btn('playWorld', '', { cls: 'go', ico: live(i, w) ? 'open' : 'play', arg: JSON.stringify([i.id, w.id]), name: `${live(i, w) ? 'Open' : 'Play'} ${w.title}`, off: i.status !== 'stopped' && !live(i, w) })}</div>`).join('')}${none(worlds.length)}</div></section>
  <section aria-label="Modules"><h2>${plural(mods.length, 'module')}</h2><div class="shelf" data-scroll="modules">${mods.map((m) => `<div class="mod"><span>${esc(m.title)}</span>${several ? `<span>${m.users.length === 1 ? esc(m.users[0].name) : plural(m.users.length, 'instance')}</span>` : ''}<span>${esc([...m.versions].join(', '))}</span></div>`).join('')}${extra.length && !mods.length ? '' : none(mods.length)}${more}</div></section></div>`;
}

function versionsPage() {
  const { site } = state;
  const have = new Set(state.versions.map((v) => v.version));
  const newest = new Map();
  for (const r of site.releases) if (r.channel === 'stable' && !newest.has(r.generation)) newest.set(r.generation, r.version);
  const installed = state.versions.map((v) => {
    const users = state.instances.filter((i) => i.versionId === v.id);
    const note = v.missing ? 'Missing' : newest.get(v.generation) === v.version ? `Newest for ${v.generation}` : '';
    return `<div class="release"><strong>${v.version}</strong><span>${note}</span><span class="users">${users.slice(0, 5).map((i) => `<img src="${esc(artOf(i))}" alt="${esc(i.name)}" title="${esc(i.name)}">`).join('')}</span>${btn('removeVersion', 'Remove', { ico: 'x', arg: v.id })}</div>`;
  }).join('');

  const offered = site.releases.filter((r) => !have.has(r.version) && (draft?.channel === 'all' || r.channel === 'stable'));
  const chosen = offered.some((r) => r.version === draft?.version) ? draft.version : offered[0]?.version;
  const groups = [...new Set(offered.map((r) => r.generation))].map((g) => `<optgroup label="Foundry ${g}">${offered.filter((r) => r.generation === g)
    .map((r) => option(r.version, `${r.version}${newest.get(g) === r.version ? ', newest' : channelName(r)}`, chosen)).join('')}</optgroup>`).join('');
  let get = '<p class="none">The list could not be loaded from foundryvtt.com.</p>';
  if (site.active) get = `<div class="get"><strong>${esc(site.active.version ?? 'Foundry')}</strong>${progress(site.active)}</div>`;
  else if (site.releases.length) {
    get = `<div class="get"><label class="menu wide"><select id="version" data-local="version" aria-label="Version">${groups}</select>${icon('down', 20)}</label><label class="menu"><select id="channel" data-local="channel" aria-label="Which versions">${option('stable', 'Stable only', draft?.channel)}${option('all', 'All releases', draft?.channel)}</select>${icon('down', 17)}</label>${btn('download', 'Download', { cls: 'main', ico: 'get', arg: chosen, off: !chosen })}</div>`;
  }
  return `<header class="head"><h1>Foundry versions</h1>${site.signedIn ? btn('signOut', 'Sign out') : btn('signIn', 'Sign in')}</header>
  <h2>Installed</h2><div class="releases">${installed || '<p class="none">None yet</p>'}</div>
  <h2>Download</h2>${site.error ? `<p class="problem" role="alert">${esc(site.error)}</p>` : ''}${get}
  <div class="releases"><div class="line paste"><label for="link">Timed link</label><input id="link" data-local="link" value="${esc(link ?? '')}" placeholder="https://" autocomplete="off">${btn('downloadLink', 'Download', { ico: 'get', off: !link || !!site.active })}</div>
  <button type="button" class="line" data-act="addVersionFile"><span>Use a zip on this computer</span>${icon('right', 21)}</button>
  <button type="button" class="line" data-act="addVersionFolder"><span>Use a Foundry folder on this computer</span>${icon('right', 21)}</button></div>`;
}

const progress = (a) => (a.unpacking
  ? '<span class="progress"><progress aria-label="Unpacking"></progress>Unpacking</span>'
  : `<span class="progress"><progress max="100" value="${a.percent}" aria-label="Downloading"></progress>${a.percent}%${btn('cancelDownload', '', { cls: 'bare', ico: 'x', name: 'Cancel download' })}</span>`);

function settingsPage() {
  const lay = (id, name) => `<button type="button" class="lay" role="radio" aria-checked="${state.layout === id}" data-act="layout" data-arg="${id}">${img(`./art/layout-${id}.jpg`)}<span>${name}<i>${state.layout === id ? icon('check', 20) : ''}</i></span></button>`;
  return `<header class="head"><h1>Settings</h1></header><div class="lays" role="radiogroup" aria-label="Layout">${lay('stage', 'Stage')}${lay('bench', 'Workbench')}</div>
  <div class="releases"><button type="button" class="line" data-act="${state.site.signedIn ? 'signOut' : 'signIn'}"><span class="label">Foundry account</span><span>${state.site.signedIn ? 'Signed in' : 'Signed out'}</span>${icon('right', 21)}</button>
  <button type="button" class="line" data-act="chooseRoot"><span class="label">New files go in</span><span>${esc(state.root)}</span>${icon('right', 21)}</button>
  <div class="line"><span class="label">Version</span><span>${esc(state.appVersion)}</span></div></div>`;
}

function welcomePage() {
  const items = found ? [...found.installs.map((v) => [`Foundry ${v.version}`, v.appPath]), ...found.data.map((d) => [d.worlds === 1 ? '1 world' : `${d.worlds} worlds`, d.path])] : [];
  const ready = found?.data.length && (found.installs.length || state.versions.length);
  return `<h1>${items.length ? 'Your Foundry' : 'Welcome'}</h1>${items.map(([a, b]) => `<div class="line"><span class="label">${esc(a)}</span><span>${esc(b)}</span></div>`).join('')}
  <div class="row">${ready ? btn('bringIn', busy ? 'Adding' : 'Add this', { cls: 'main', off: busy }) : ''}${state.versions.length || found?.installs.length ? btn('new', 'New instance', { cls: ready ? '' : 'main', ico: 'plus' }) : btn('go', 'Get Foundry', { cls: 'main', ico: 'get', arg: 'versions' })}</div>`;
}

const page = () => ({ library: libraryPage, versions: versionsPage, settings: settingsPage })[view]();

// Stage

function stage() {
  const i = picked();
  const nav = (id, label) => `<button type="button" data-act="${id === 'home' ? 'home' : 'go'}" data-arg="${id}"${view === id ? ' aria-current="page"' : ''}>${label}</button>`;
  const top = `<header class="top"><nav aria-label="Main">${nav('home', 'Play')}${state.instances.length ? nav('library', 'Library') : ''}${nav('versions', 'Versions')}</nav><button type="button" class="square" data-act="go" data-arg="settings" aria-label="Settings"${view === 'settings' ? ' aria-current="page"' : ''}>${icon('gear', 21)}</button></header>`;
  if (view === 'home' && !i) return `<main class="stage dark">${img('./art/nether.jpg', 'back')}<div class="shade"></div>${top}<section class="welcome" data-scroll="welcome">${welcomePage()}</section></main>`;
  if (view === 'home') {
    return `<main class="stage dark">${img(artOf(i), 'back')}<div class="shade"></div>${top}
    <section class="hero"><h1 class="${i.name.length > 22 ? 'long' : ''}">${esc(i.name)}</h1><p>${esc(systemOf(i))}${played(i)}</p><div class="controls">${playButtons(i)}<div class="picks">${pickers(i)}<button type="button" class="pick" data-act="modules"><span>Modules</span><b>${i.modules.length}</b>${icon('right', 18)}</button></div></div></section>
    <aside><div class="list" data-scroll="list" role="group" aria-label="Instances">${instanceRows()}</div><div class="row">${btn('new', 'New instance', { cls: 'ghost', ico: 'plus' })}${btn('edit', 'Edit', { cls: 'ghost', ico: 'edit' })}</div></aside></main>`;
  }
  if (view === 'new' || view === 'edit') {
    const src = view === 'edit' ? artOf(i) : draftArt();
    return `<main class="stage split"><div class="side">${img(src, 'back')}<div class="shade"></div><button type="button" class="back-link" data-act="home">${icon('left', 21)}Play</button><div class="side-name"><h2 class="${draft.name.length > 16 ? 'long' : ''}">${esc(draft.name || 'New instance')}</h2>${view === 'edit' ? btn('changePicture', 'Change picture', { cls: 'ghost ring', ico: 'picture' }) : ''}</div></div><section class="panel" data-scroll="panel"><h1>${view === 'edit' ? 'Edit instance' : 'New instance'}</h1>${form()}</section></main>`;
  }
  return `<main class="stage light">${top}<section class="page ${view}" data-scroll="page">${page()}</section></main>`;
}

const draftArt = () => {
  const from = draft?.source === 'copy' ? state.instances.find((x) => x.id === draft.from) : null;
  return from ? artOf(from) : './art/spark.jpg';
};

// Workbench

function workbench() {
  const i = picked();
  const nav = (id, label, ico) => `<button type="button" data-act="${id === 'home' ? 'home' : 'go'}" data-arg="${id}" aria-label="${label}" title="${label}"${view === id || (id === 'home' && (view === 'new' || view === 'edit')) ? ' aria-current="page"' : ''}>${icon(ico, 21)}</button>`;
  const rail = `<nav class="rail" aria-label="Main">${nav('home', 'Instances', 'grid')}${state.instances.length ? nav('library', 'Library', 'library') : ''}${nav('versions', 'Foundry versions', 'get')}<span class="gap"></span>${nav('settings', 'Settings', 'gear')}</nav>`;
  const list = `<aside><div class="row"><label class="find">${icon('search', 18)}<input id="search" data-local="search" value="${esc(search)}" placeholder="Search instances" aria-label="Search instances"></label>${btn('new', '', { cls: 'add', ico: 'plus', name: 'New instance' })}</div><div class="list" data-scroll="list" role="group" aria-label="Instances">${instanceRows()}</div></aside>`;
  let body;
  if (['library', 'versions', 'settings'].includes(view)) body = `<section class="page ${view}" data-scroll="page">${page()}</section>`;
  else if (view === 'new' || view === 'edit') {
    body = `${list}<section class="detail" data-scroll="detail"><div class="banner">${img(view === 'edit' ? artOf(i) : draftArt())}<h1>${view === 'edit' ? esc(i.name) : 'New instance'}</h1>${view === 'edit' ? `<div class="row">${btn('changePicture', 'Change picture', { ico: 'picture' })}</div>` : ''}</div>${form()}</section>`;
  } else if (!i) body = `<section class="page welcome" data-scroll="page">${welcomePage()}</section>`;
  else {
    body = `${list}<section class="detail"><div class="banner">${img(artOf(i))}<div><h1>${esc(i.name)}</h1><p>${esc(systemOf(i))}${played(i)}</p></div><div class="row">${playButtons(i)}</div></div>
    <div class="picks">${pickers(i)}</div>
    <div class="mods" data-scroll="mods"><header><h2>${i.modules.length === 1 ? '1 module' : `${i.modules.length} modules`}</h2>${btn('edit', 'Edit', { ico: 'edit' })}</header><div class="cols">${i.modules.map((m) => `<div><span>${esc(m.title)}</span><span>${esc(m.version)}</span></div>`).join('')}</div></div></section>`;
  }
  return `<main class="bench"><div class="strip"></div>${rail}${body}</main>`;
}

// Drawing

function render(force = false) {
  if (!state) return;
  const html = bench() ? workbench() : stage();
  if (html === shown && !force) return;
  shown = html;
  const active = document.activeElement;
  const keep = active?.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
  const act = active?.dataset?.act ? `[data-act="${active.dataset.act}"][data-arg="${CSS.escape(active.dataset.arg ?? '')}"]` : null;
  const scrolls = [...root.querySelectorAll('[data-scroll]')].map((e) => [e.dataset.scroll, e.scrollTop]);
  document.body.className = `${state.layout}${mac ? ' mac' : ''}`;
  root.innerHTML = html;
  for (const [name, top] of scrolls) { const e = root.querySelector(`[data-scroll="${name}"]`); if (e) e.scrollTop = top; }
  const target = keep ? document.getElementById(keep.id) : act ? root.querySelector(act) : null;
  if (target) {
    target.focus({ preventScroll: true });
    if (keep?.start != null && target.setSelectionRange) try { target.setSelectionRange(keep.start, keep.end); } catch { /* Not a text field. */ }
  }
  window.fvm.call('frame', !bench() && view === 'home' ? '#ffffff' : '#1a2030');
}

function go(to) { view = to; draft = null; root.querySelectorAll('[data-scroll]').forEach((e) => { if (e.dataset.scroll !== 'list') e.scrollTop = 0; }); render(); }

function copyDefaults() {
  const from = state.instances.find((i) => i.id === draft.from && i.worlds.length) ?? state.instances.find((i) => i.worlds.length);
  draft.from = from?.id ?? '';
  if (!from?.worlds.some((w) => w.id === draft.world)) draft.world = from?.world ?? from?.worlds[0]?.id ?? '';
  const title = from?.worlds.find((w) => w.id === draft.world)?.title;
  if (!draft.named && draft.source === 'copy') draft.name = title ?? '';
}

function useFolder(hit) {
  draft.folder = hit.path;
  draft.found = hit;
  if (hit.version) draft.versionId = hit.version;
  if (!draft.named) draft.name = 'My Foundry';
}

async function play(id) {
  const result = await call('play', id);
  if (result?.elsewhere) {
    const { name } = state.instances.find((i) => i.id === id);
    const what = result.elsewhere.world ?? name;
    if (await ask(`${what} is already open`, `Another Foundry has the data folder for ${name} open. Close that one to play from here.`, 'Open in browser')) await call('openElsewhere', id);
    return;
  }
  if (!result?.confirm) return;
  const { world, from, to } = result.confirm;
  const old = parseInt(from, 10);
  if (await ask(`Update ${world} to Foundry ${parseInt(to, 10)}?`, `It was last saved in ${from}. Once it opens in ${to} it will not open in ${old} again. A backup of the world is made first.`, 'Back up and play')) await call('play', id, { upgrade: true });
}

const acts = {
  home: () => go('home'),
  go: (to) => go(to),
  select: async (id) => { view = 'home'; draft = null; await call('select', id); render(); },
  play,
  stop: (id) => call('stop', id),
  open: (id) => call('open', id),
  openWorld: async (arg) => {
    const [id, world] = JSON.parse(arg);
    const i = state.instances.find((x) => x.id === id);
    if (i.world !== world) await call('update', id, { world });
    await call('select', id);
    go('home');
  },
  playWorld: async (arg) => {
    const [id, world] = JSON.parse(arg);
    const i = state.instances.find((x) => x.id === id);
    if (i.status === 'running') { await call('open', id); return; }
    await acts.openWorld(arg);
    await play(id);
  },
  addModules: (arg) => call('addModules', lib.from, JSON.parse(arg)),
  modules: () => { lib = { search: '', from: state.selected }; go('library'); },
  layout: (name) => call('layout', name),
  new: async () => {
    if (!state.versions.length && found?.installs.length) { for (const v of found.installs) await call('addVersion', v.appPath); await call('adoptLocal'); }
    if (!state.versions.length && !found?.installs.length) { go('versions'); return; }
    const port = await call('nextPort');
    state = await call('state');
    view = 'new';
    draft = { name: '', named: false, source: state.instances.some((i) => i.worlds.length) ? 'copy' : 'empty', from: state.selected, world: '', modules: 'yes', folder: '', versionId: state.versions[0].id, who: 'me', port };
    const hit = await call('suggestData');
    if (hit) { draft.source = 'folder'; useFolder(hit); }
    copyDefaults();
    render();
  },
  edit: () => { const { name, versionId, who, port } = picked(); view = 'edit'; draft = { name, versionId, who, port }; render(); },
  pickFolder: async () => { const hit = await call('chooseData'); if (hit) { useFolder(hit); render(); } },
  create: () => working(async () => { await call('create', { ...draft, modules: draft.modules === 'yes' }); view = 'home'; draft = null; }),
  saveEdit: () => working(async () => { await call('update', state.selected, draft); view = 'home'; draft = null; }),
  remove: async () => {
    const i = picked();
    if (await ask(`Remove ${i.name}?`, `It leaves this list. Its worlds and files stay in ${i.dataPath}.`, 'Remove', true)) { await call('remove', i.id); go('home'); }
  },
  bringIn: () => working(async () => {
    for (const v of found.installs) await call('addVersion', v.appPath);
    const fresh = await call('state');
    for (const [n, d] of found.data.entries()) await call('create', { source: 'folder', folder: d.path, name: n ? `My Foundry ${n + 1}` : 'My Foundry', versionId: fresh.versions[0].id, port: await call('nextPort'), who: 'me' });
  }),
  showFolder: () => call('showFolder', state.selected),
  changePicture: () => call('changePicture', state.selected),
  download: (v) => call('download', v),
  cancelDownload: () => call('cancelDownload'),
  downloadLink: async () => { await call('downloadLink', link); link = null; render(); },
  removeVersion: async (id) => {
    const v = state.versions.find((x) => x.id === id);
    if (await ask(`Remove Foundry ${v.version}?`, v.managed ? 'Its program files are deleted. You can download it again.' : `It leaves this list. The program stays in ${v.path}.`, 'Remove', true)) await call('removeVersion', id);
  },
  addVersionFile: () => call('addVersionFile'),
  addVersionFolder: () => call('addVersionFolder'),
  signIn: () => call('signIn'),
  signOut: () => call('signOut'),
  chooseRoot: () => call('chooseRoot')
};

async function working(fn) {
  busy = true; render();
  try { await fn(); } finally { busy = false; state = await call('state'); render(); }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) Promise.resolve(acts[el.dataset.act](el.dataset.arg)).catch(() => {});
});

document.addEventListener('input', (e) => {
  const { field: key, local } = e.target.dataset;
  if (key && e.target.type !== 'radio' && e.target.tagName !== 'SELECT') {
    draft[key] = e.target.value;
    if (key === 'name') { draft.named = !!e.target.value; render(); }
  }
  if (local === 'search') { search = e.target.value; render(); }
  if (local === 'lib-search') { lib.search = e.target.value; render(); }
  if (local === 'link') { link = e.target.value; render(); }
});

document.addEventListener('change', (e) => {
  const { field: key, local, pick } = e.target.dataset;
  if (pick) { call('update', state.selected, { [pick]: e.target.value }).catch(() => render(true)); return; }
  if (local === 'lib-from') { lib.from = e.target.value; render(); return; }
  if (local === 'channel' || local === 'version') { draft = { ...draft, [local]: e.target.value }; render(); return; }
  if (key && (e.target.type === 'radio' || e.target.tagName === 'SELECT')) {
    draft[key] = e.target.value;
    if (view === 'new') copyDefaults();
    render();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input[data-field]') && !busy) (view === 'edit' ? acts.saveEdit() : acts.create()).catch(() => {});
  if (e.key === 'Escape' && !askBox.open && (view === 'new' || view === 'edit') && !busy) go('home');
});

window.fvm.onState((next) => { state = next; render(); });
window.fvm.onNotice(say);
state = await call('state');
if (!state.instances.length) found = await call('findExisting');
render();
