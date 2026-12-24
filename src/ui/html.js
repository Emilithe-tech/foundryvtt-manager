import { icon } from './icons.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const img = (src, cls = '') => `<img class="${cls}" src="${esc(src)}" alt="">`;
export const btn = (act, label, { cls = '', ico = '', arg = '', off = false, name = '' } = {}) =>
  `<button type="button" class="btn ${cls}" data-act="${act}" data-arg="${esc(arg)}"${off ? ' disabled' : ''}${name ? ` aria-label="${esc(name)}"` : ''}>${ico ? icon(ico, 19) : ''}${esc(label)}</button>`;
export const option = (value, label, on) => `<option value="${esc(value)}"${String(value) === String(on ?? '') ? ' selected' : ''}>${esc(label)}</option>`;
export const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
export const find = (key, value, label) => `<label class="find">${icon('search', 18)}<input id="${key}" data-local="${key}" value="${esc(value)}" placeholder="${esc(label)}" aria-label="${esc(label)}"></label>`;
export const menu = (key, label, options) => `<label class="menu"><select id="${key}" data-local="${key}" aria-label="${label}">${options}</select>${icon('down', 17)}</label>`;

const hash = (s) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7);
const ARTS = ['otari', 'nether', 'vault', 'veil', 'forest', 'space', 'cave', 'spark', 'war'];
export const artOf = (i) => (i.hasPicture ? `fvm://picture/${i.id}?${i.pictureKey}` : `./art/${i.art}.jpg`);
export const worldArt = (i, w) => (w.hasPicture ? `fvm://picture/${i.id}/${encodeURIComponent(w.id)}` : w.id === i.world ? artOf(i) : `./art/${ARTS[hash(w.id) % ARTS.length]}.jpg`);

const SHORT = { pf2e: 'PF2', sf2e: 'SF2', dnd5e: '5e', pf1: 'PF1', swade: 'SW', 'shadowrun5e': 'SR5' };
/** Packages carry no picture of their own, so each gets a coloured tile with its initials. */
export const tile = (id, title) => {
  const words = title.replace(/['’]s?\b/g, '').replace(/\(.*?\)|[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const letters = SHORT[id] ?? (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2));
  return `<span class="tile t${hash(id) % 10}" aria-hidden="true">${esc(letters)}</span>`;
};
