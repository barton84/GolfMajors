// Fantasy Golf Draft - single page app (no build step)
import { CROP_MAX_ZOOM, cropFit, cropStart, cropClamp, cropRect } from './crop.mjs';
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const app = $('#app');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const adminToken = () => store.get('adminToken');
const isAdmin = () => !!adminToken();

// The last answer from every read, so moving between tabs can draw straight away and then
// quietly correct itself when the fresh data lands. Nothing here is persisted.
const seen = new Map();
const peek = (path) => seen.get(path) || null;
const forget = (match) => { for (const k of seen.keys()) if (k.includes(match)) seen.delete(k); };

async function api(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (adminToken()) headers.authorization = `Bearer ${adminToken()}`;
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (method === 'GET' && res.ok) seen.set(path, data);
  else if (method !== 'GET') forget('/draft/');   // anything we changed, re-read for real
  if (data && data.offline) offlineSince = data.cachedAt || offlineSince;
  else if (method === 'GET' && res.ok) offlineSince = null;
  if (res.status === 401 && path.startsWith('/admin') && path !== '/admin/login') {
    store.del('adminToken');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Offline support, and telling people when a new version has landed. Registered late so it never
// delays first paint. A page left open for days would otherwise keep running old code.
let wantReload = false;
function showUpdateBar(reg) {
  if (document.getElementById('updBar')) return;
  const bar = document.createElement('div');
  bar.id = 'updBar';
  bar.className = 'updbar';
  bar.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M4 20v-4.5h4.5"/></svg>
    <span>A new version is ready</span>
    <button type="button" class="btn sm primary" id="updGo">Reload</button>
    <button type="button" class="updx" id="updX" aria-label="Not now">&times;</button>`;
  document.body.appendChild(bar);
  requestAnimationFrame(() => bar.classList.add('in'));
  document.getElementById('updX').onclick = () => bar.remove();
  document.getElementById('updGo').onclick = () => {
    wantReload = true;
    document.getElementById('updGo').textContent = 'Reloading...';
    if (reg?.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    else location.reload();
  };
}
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      // A worker that has finished installing while an older one is in charge means a new
      // version is sitting there ready. Without a controller this is the very first visit.
      const watch = (w) => w && w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBar(reg);
      });
      if (reg.waiting && navigator.serviceWorker.controller) showUpdateBar(reg);
      watch(reg.installing);
      reg.addEventListener('updatefound', () => watch(reg.installing));
      const check = () => { if (!document.hidden) reg.update().catch(() => {}); };
      setInterval(check, 15 * 60_000);
      document.addEventListener('visibilitychange', check);
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (wantReload) location.reload(); });
    } catch {}
  });
}
let offlineSince = null;  // set when a response came from the cache instead of the network

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
async function guard(fn) {
  const page = routeTicket;
  try { return await fn(); } catch (e) {
    // A page that finished loading after you had already moved on has nothing left to draw
    // into. That's not worth an error on the page you're looking at now.
    if (page !== routeTicket && e instanceof TypeError) { console.warn('Late draw skipped:', e); return; }
    toast(e.message, 4000);
  }
}
function confirmBox(title, text, okLabel = 'Confirm') {
  const m = $('#modal');
  m.innerHTML = `<h3>${esc(title)}</h3><p class="muted">${text}</p><div class="row" style="justify-content:flex-end;margin-top:16px"><button class="btn" value="no">Cancel</button><button class="btn primary" value="yes">${esc(okLabel)}</button></div>`;
  m.showModal();
  return new Promise((resolve) => {
    $$('button', m).forEach((b) => (b.onclick = () => { m.close(); resolve(b.value === 'yes'); }));
    m.onclose = () => resolve(false);
  });
}

const fmtPar = (n) => (n === null || n === undefined || Number.isNaN(n) ? '-' : n === 0 ? 'E' : n > 0 ? `+${n}` : `${n}`);
// The other way round: ESPN hands back "E", "-4" or "+2" as text.
const toPar = (v) => { const t = String(v ?? '').trim(); if (!t) return null; if (/^e$/i.test(t)) return 0; const n = Number(t.replace('+', '')); return Number.isNaN(n) ? null : n; };
const parCls = (n) => (typeof n === 'number' && n < 0 ? 'under' : '');
function fmtTee(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
// Manager colors: assigned automatically by the manager's position in the draft's manager list.
const PALETTE = [
  ['#2563eb', '#fff'], ['#dc2626', '#fff'], ['#12883e', '#fff'], ['#9333ea', '#fff'], ['#cd4d0b', '#fff'], ['#07819e', '#fff'],
  ['#db2777', '#fff'], ['#ca8a04', '#1a1400'], ['#4f46e5', '#fff'], ['#65a30d', '#101a00'], ['#0f766e', '#fff'], ['#78716c', '#fff'],
];
function mgrColor(draft, managerId) {
  const i = (draft.managers || []).findIndex((m) => m.id === managerId);
  if (i < 0) return ['#888', '#fff'];
  const m = draft.managers[i];
  return m.color ? [m.color, m.colorText || '#fff'] : PALETTE[i % PALETTE.length];
}
// Tournaments are written several ways across five years of spreadsheets. One id each.
// The four. Mirrors lib/majors.mjs, which is the authority; this is only for what the form shows.
const MAJOR_TITLES = ['The Masters', 'PGA Championship', 'U.S. Open', 'The Open'];
const MAJOR_ALIAS = {
  'the masters': 'the-masters', masters: 'the-masters',
  'pga championship': 'pga-championship', pga: 'pga-championship',
  'u.s. open': 'u-s-open', 'us open': 'u-s-open', 'the u.s. open': 'u-s-open',
  'the open': 'the-open', 'the open championship': 'the-open', 'open championship': 'the-open',
  'the players': 'the-players', players: 'the-players', 'the players championship': 'the-players',
};
const historyId = (year, tournament) => {
  const k = String(tournament).trim().toLowerCase();
  return `hist-${year}-${MAJOR_ALIAS[k] || k.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
};

const mgrDot = (draft, id) => `<i class="mdot" style="background:${mgrColor(draft, id)[0]}"></i>`;

// One manager's face, or their initials in their colour when they have not put a photo up.
// The version in the URL changes with the photo, so the browser can cache it for good.
const avatarUrl = (a) => (a ? `/api/avatar/${encodeURIComponent(a.slug)}?v=${a.v}` : null);
// Every page draws itself from scratch, so each visit made brand new <img> tags. They were lazy
// and decoded off to the side, which left the coloured circle showing for a frame or two before
// the face popped back in, every single time. Once a photo has loaded, it is kept here, decoded
// and held in memory, and later tags for it are drawn straight away.
const facesReady = new Map();   // url -> the Image that keeps it decoded
document.addEventListener('load', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.closest('.face')) return;
  const url = img.getAttribute('src');
  if (!url || facesReady.has(url)) return;
  const keep = new Image();
  keep.src = url;
  keep.decode?.().catch(() => {});
  facesReady.set(url, keep);
}, true);
const faceImg = (url) => (facesReady.has(url)
  ? `<img src="${esc(url)}" alt="" decoding="sync" />`
  : `<img src="${esc(url)}" alt="" loading="lazy" decoding="async" />`);
function mgrFace(draft, id, cls = '') {
  const m = (draft.managers || []).find((x) => x.id === id);
  const [bg, fg] = mgrColor(draft, id);
  const name = m?.name || '';
  const url = avatarUrl(m?.avatar);
  const p = name ? ` data-p="${esc(personSlug(name))}" data-n="${esc(name)}"` : '';
  return url
    ? `<span class="face ${cls}"${p} style="background:${bg}">${faceImg(url)}</span>`
    : `<span class="face ${cls}"${p} style="background:${bg};color:${fg}">${esc(initials(name))}</span>`;
}
// Two letters, so Chase and Cody don't both come out as C.
const initials = (name) => {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length > 1 ? w[0][0] + w[1][0] : w[0].slice(0, 2)).toUpperCase();
};
const REACTIONS = ['🔥', '😂', '🤮', '🐐', '👀', '💩', '👍', '👎', '💀', '🤡', '🤯', '👴', '💪', '🤬', '👬'];
// Each manager's picker puts the reactions they use most first: what they have used on this
// phone, plus what they have already put on this draft's board. Ties keep the standard order.
const rxUsed = (name, emo) => {
  if (!name) return;
  const k = `rxUse:${personSlug(name)}`;
  const counts = store.get(k, {}) || {};
  counts[emo] = (counts[emo] || 0) + 1;
  store.set(k, counts);
};
function rxOrder(draft, name) {
  if (!name) return REACTIONS;
  const counts = { ...(store.get(`rxUse:${personSlug(name)}`, {}) || {}) };
  draft.picks.forEach((p) => Object.entries(p.rx || {}).forEach(([e, who]) => { if (who.includes(name)) counts[e] = (counts[e] || 0) + 0.5; }));
  return [...REACTIONS].sort((a, b) => (counts[b] || 0) - (counts[a] || 0) || REACTIONS.indexOf(a) - REACTIONS.indexOf(b));
}
// The reactions on a pick, as the board shows them: the top two, with how many.
function rxBadge(p) {
  const list = Object.entries(p.rx || {}).filter(([, n]) => n.length).sort((a, b) => b[1].length - a[1].length).slice(0, 2);
  return list.length ? `<span class="tb-rx">${list.map(([e, n]) => `${e}${n.length > 1 ? `<b>${n.length}</b>` : ''}`).join('')}</span>` : '';
}
const fmtSalary = (n) => `$${Number(n).toLocaleString('en-US')}`;
const statusLabel = { setup: 'Setting up', drafting: 'Drafting', live: 'Live', final: 'Final' };

// ---------- theme ----------
// The rest describes each theme for the little preview in the Appearance picker: the header,
// the page, a card on it, the highlight colour and the heading font.
const THEMES = [
  { key: 'golf', label: 'Golf', bar: '#0b5d2e', barInk: '#ffffff', bg: '#f5f2e8', card: '#ffffff', hi: '#c9a227', ink: '#17261d', font: "'Fraunces', Georgia, serif", desc: 'Cream and fairway green', dark: false },
  { key: 'clubhouse', label: 'Masters', bar: '#ffffff', barInk: '#006747', bg: '#f6f3ea', card: '#ffffff', hi: '#006747', ink: '#14291f', font: "'Libre Caslon Text', Georgia, serif", desc: 'White, green and a leaderboard serif', dark: false },
  { key: 'midnight', label: 'Midnight', bar: '#000000', barInk: '#f2f2f7', bg: '#000000', card: '#1c1c1e', hi: '#30d158', ink: '#f2f2f7', font: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif", desc: 'Pure black, like the iPhone', dark: true },
  { key: 'mint', label: 'Mint', bar: '#0a0e17', barInk: '#dce3ee', bg: '#0a0e17', card: '#111725', hi: '#45f0ae', ink: '#dce3ee', font: "'Geist', 'Inter', system-ui, sans-serif", desc: 'Navy with bright mint', dark: true },
  { key: 'emerald', label: 'Emerald', bar: '#0b2e23', barInk: '#d6f7e8', bg: '#071d16', card: '#0e3b2e', hi: '#e9c46a', ink: '#d6f7e8', font: "'Inter', system-ui, sans-serif", desc: 'Deep green and gold', dark: true },
  { key: 'arena', label: 'Arena', bar: '#1b1040', barInk: '#ffffff', bg: '#0f0a1f', card: '#1c1438', hi: '#34d399', ink: '#efeafd', font: "'Inter', system-ui, sans-serif", desc: 'Purple with neon green', dark: true },
];
function applyTheme(t) {
  const pick = THEMES.find((x) => x.key === t) || THEMES[0];
  document.documentElement.dataset.theme = pick.key;
  store.set('theme', pick.key);
  syncBarColour();
}
// The browser's own bar colour (Android, older iPhones, the app switcher) follows the strip
// behind the status bar, which follows the theme and whether you are in the draft room.
function syncBarColour() {
  const fill = document.getElementById('statusfill');
  const c = fill && getComputedStyle(fill).backgroundColor;
  const pick = THEMES.find((x) => x.key === document.documentElement.dataset.theme) || THEMES[0];
  document.querySelector('meta[name=theme-color]').content = c && c !== 'rgba(0, 0, 0, 0)' ? c : pick.bar;
}
// Appearance: one row per theme with a small picture of what it looks like, light ones first.
// Tapping a row switches straight away, so the page behind is the real preview.
function themePreview(t) {
  return `<span class="tp-pic" aria-hidden="true" style="background:${t.bg};border-color:${t.dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.12)'}">
    <span class="tp-bar" style="background:${t.bar};color:${t.barInk};${t.bar === '#ffffff' ? `box-shadow:inset 0 -2px 0 ${t.hi}` : ''}"><i style="background:${t.barInk}"></i></span>
    <span class="tp-card" style="background:${t.card}"><i style="background:${t.ink}"></i><b style="background:${t.hi}"></b></span>
  </span>`;
}
function themePickerHtml() {
  const cur = document.documentElement.dataset.theme || 'golf';
  const group = (dark) => THEMES.filter((t) => t.dark === dark).map((t) => `<button type="button" class="tp-row ${t.key === cur ? 'on' : ''}" data-theme-set="${t.key}" role="radio" aria-checked="${t.key === cur}">
      ${themePreview(t)}
      <span class="tp-txt"><b style="font-family:${t.font}">${esc(t.label)}</b><span class="tiny muted">${esc(t.desc)}</span></span>
      <span class="tp-tick" aria-hidden="true"></span></button>`).join('');
  return `<div class="tp" role="radiogroup" aria-label="Appearance"><div class="tp-h">Light</div>${group(false)}<div class="tp-h">Dark</div>${group(true)}</div>`;
}
function wireThemePicker(el) {
  $$('[data-theme-set]', el).forEach((b) => (b.onclick = () => {
    applyTheme(b.dataset.themeSet);
    $$('[data-theme-set]', el).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
  }));
}
// The button on a wide screen steps through the themes in order.
$('#themeToggle').onclick = () => {
  const cur = document.documentElement.dataset.theme || 'golf';
  const i = THEMES.findIndex((x) => x.key === cur);
  applyTheme(THEMES[(i + 1) % THEMES.length].key);
};
try { const t = localStorage.getItem('theme'); applyTheme(t ? JSON.parse(t) : 'golf'); } catch { applyTheme('golf'); }

// ---------- haptics ----------
// A small buzz when a button is tapped. Android (Chrome, Samsung) has navigator.vibrate, so it
// gets real patterns. Safari on iPhone has no vibrate at all; the one thing that buzzes there is
// the native switch control, which ticks the Taptic Engine when it flips. Up to iOS 26.4 a hidden
// switch could be flipped from code. Apple closed that in iOS 26.5: now only a real finger on the
// switch (or on a <label> tied to it) ticks. So on an iPhone every tappable thing gets a
// transparent label laid over it, tied to one hidden switch. Your tap lands on the label, the
// switch flips and ticks, and straight away, inside the same tap, the button underneath is
// clicked for real, so it does exactly what it always did. Phones only, and it can be turned
// off under Account > Preferences.
const haptics = (() => {
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  // localStorage hapForce lets a desktop test browser run the iPhone path.
  const ios = touch && (typeof navigator.vibrate !== 'function' || !!store.get('hapForce'));
  const PATTERN = { tap: 8, select: 6, success: [14, 70, 22], warn: [24, 50, 24] };
  const on = () => touch && store.get('haptics', true) !== false;
  function buzz(kind = 'tap') {
    if (!on() || ios) return;      // an iPhone only ticks from a finger, see below
    try { navigator.vibrate(PATTERN[kind] || PATTERN.tap); } catch {}
  }
  // Every button, link button, tab and reaction. Android buzzes from this one listener.
  const TAPPABLE = 'button, .btn, a.srow, a.me-row, .bottomnav a, .tabs a, a.rs, .me-btn, summary, [data-haptic]';
  if (!ios) {
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      const hit = t.closest(`${TAPPABLE}, input[type=checkbox]`);
      if (!hit || hit.disabled || hit.dataset.haptic === 'off') return;
      buzz(hit.dataset.haptic || (hit.matches('input[type=checkbox], [data-theme-set], .seg button, .seg2 button') ? 'select' : 'tap'));
    }, true);
    return { buzz, supported: touch, on, refresh() {} };
  }

  // ----- iPhone -----
  let sw = null;
  let pending = null;      // the button whose label was just tapped
  const ensureSwitch = () => {
    if (sw) return;
    // Full size and with its native look: a squashed or restyled switch doesn't tick.
    sw = document.createElement('input');
    sw.type = 'checkbox'; sw.setAttribute('switch', ''); sw.id = 'hapSw'; sw.className = 'hap-sw';
    sw.tabIndex = -1; sw.setAttribute('aria-hidden', 'true');
    document.body.appendChild(sw);
    // The switch has flipped (and ticked). Now press the real button, still inside the tap, so
    // anything that needs a tap (share sheet, file picker, notifications) is still allowed.
    sw.addEventListener('change', () => { const h = pending; pending = null; if (h && h.isConnected) h.click(); });
  };
  const wants = (el) => el instanceof Element && el.matches(TAPPABLE) && !el.disabled
    && el.dataset.haptic !== 'off' && !el.closest('label, .hap-sw, select, .tb-wrap');
  function cover(root) {
    if (!on()) return;
    const els = root.matches?.(TAPPABLE) ? [root, ...root.querySelectorAll(TAPPABLE)] : [...root.querySelectorAll(TAPPABLE)];
    for (const el of els) {
      if (!wants(el) || el.querySelector(':scope > .hap-ov')) continue;
      ensureSwitch();
      const l = document.createElement('label');
      l.className = 'hap-ov'; l.htmlFor = 'hapSw'; l.setAttribute('aria-hidden', 'true');
      el.prepend(l);      // first, so a button inside this one still sits on top of it
      if (getComputedStyle(el).position === 'static') el.classList.add('hap-rel');
    }
  }
  function refresh() {
    if (on()) cover(document.body);
    else $$('.hap-ov').forEach((l) => l.remove());
  }
  // The app redraws most of the page as it polls, so new buttons are covered as they arrive.
  new MutationObserver((list) => {
    if (!on()) return;
    for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList.contains('hap-ov')) cover(n);
  }).observe(document.documentElement, { childList: true, subtree: true });
  // A tap on a label: keep it away from the page's own click handlers (the button gets a clean
  // click of its own in a moment) and let the label flip the switch.
  document.addEventListener('click', (e) => {
    const l = e.target instanceof Element && e.target.closest('.hap-ov');
    if (!l) return;
    e.stopImmediatePropagation();
    const host = l.parentElement;
    if (host.disabled) { e.preventDefault(); return; }
    pending = host;
    // If the switch somehow didn't flip, the button still gets its click.
    setTimeout(() => { if (pending === host) { pending = null; host.click(); } }, 0);
  }, true);
  if (document.body) refresh(); else addEventListener('DOMContentLoaded', refresh);
  return { buzz, supported: touch, on, refresh };
})();

// ---------- routing ----------
let index = { currentId: null, drafts: [] };
let loadedDraft = null;   // the last tournament fetched in full, for the stub case above
// Polling pauses while the tab is hidden (phone locked, other tab in front) and catches up the
// moment it's visible again, so a phone left on the counter isn't calling the server all day.
let timers = [];
const clearTimers = () => { timers.forEach((t) => clearInterval(t.id)); timers = []; };
const every = (fn, ms) => {
  const t = { fn, ms, last: Date.now() };
  t.id = setInterval(() => {
    if (document.hidden) return;
    t.last = Date.now();
    fn();
  }, ms);
  timers.push(t);
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  for (const t of timers) if (Date.now() - t.last >= t.ms) { t.last = Date.now(); t.fn(); }
});

async function loadIndex() {
  index = await api('GET', '/drafts').catch(() => ({ currentId: null, drafts: [] }));
  // Tournaments imported from the old spreadsheets stay out of the picker, or it would be
  // twenty entries long. They are still opened from Past Winners.
  const pick = index.drafts.filter((d) => !d.historical);
  const p = $('#draftPicker');
  p.innerHTML = pick.length
    ? pick.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}${d.status === 'final' ? '' : ` (${statusLabel[d.status]})`}</option>`).join('')
    : '<option value="">No tournaments yet</option>';
  // Rebuilding the list loses the selection, and this often finishes after the page has drawn,
  // so put back whichever tournament the page is showing.
  if (pickerId) setPicker(pickerId);
}
let pickerId = null;
function setPicker(id) {
  pickerId = id;
  const p = $('#draftPicker');
  // An old tournament is kept out of the picker, but if you are looking at one it should say
  // so rather than sitting blank.
  if (!p.querySelector(`option[value="${CSS.escape(id)}"]`)) {
    const entry = index.drafts.find((d) => d.id === id);
    const o = document.createElement('option');
    o.value = id;
    o.textContent = entry?.name || (loadedDraft?.id === id ? loadedDraft.name : '') || id;
    p.prepend(o);
  }
  p.value = id;
}
$('#draftPicker').onchange = (e) => { if (e.target.value) location.hash = `#/d/${e.target.value}`; };

// Phone navigation lives in a bottom bar: four destinations plus More.
const NAV_ICON = {
  draft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>',
  leaderboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M7 20V11M12 20V5M17 20v-6"/><path d="M4 20h16"/></svg>',
  cut: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 15h16"/><path d="M6 10.5l4-4 4 3 4-5"/><circle cx="18" cy="19" r="1.4"/></svg>',
  field: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9 5v14"/><path d="M9 5l8 3-8 3z" fill="currentColor" stroke="none"/><ellipse cx="12" cy="19" rx="7" ry="2"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="6" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18" cy="12" r="1.7"/></svg>',
};
const MORE_VIEWS = ['rules', 'history', 'stats', 'schedule', 'admin'];

// Park the pill over whichever tab is active. Measured rather than calculated, so it stays
// right whatever the tab count or the phone width.
function moveNavPill(animate = true) {
  const nav = $('#bottomnav');
  const pill = nav && $('.navpill', nav);
  const on = nav && $('a.on', nav);
  if (!pill) return;
  if (!on) { pill.style.opacity = '0'; return; }
  const n = nav.getBoundingClientRect();
  const r = on.getBoundingClientRect();
  pill.style.transition = animate && pill.dataset.placed ? '' : 'none';
  pill.style.width = `${r.width}px`;
  pill.style.height = `${r.height}px`;
  pill.style.transform = `translateX(${r.left - n.left}px)`;
  pill.style.opacity = '1';
  pill.dataset.placed = '1';
  if (!animate) requestAnimationFrame(() => { pill.style.transition = ''; });
}
addEventListener('resize', () => moveNavPill(false));

// ---------- swipe between the bottom tabs (phones) ----------
// Drag the page sideways and it follows your finger, with the next tab's page alongside it: the
// last time you saw that tab, or a placeholder if you haven't opened it yet. Let go past 35% of
// the screen, or with a flick, and the switch finishes; otherwise both spring back. The first and
// last tabs stretch a little and settle. Tapping a tab slides the same way. The top bar, the tab
// bar, floating buttons, sheets, form fields, the draft room and anything that scrolls sideways
// on its own keep their touches, and so does the screen edge, which Safari uses for Back. Reduce
// Motion switches tabs with no slide. The admin can turn swiping off for everyone.
const phoneNav = matchMedia('(max-width: 860px)');
const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
const SWIPE_COMMIT = 0.35;      // share of the screen width
const SWIPE_FLICK = 0.35;       // px per ms
let swipeNav = false;           // a swipe is changing tab: showView skips its fade and tap slide
const swipeEnabled = () => index?.prefs?.swipeTabs !== false;
const tabSnaps = new Map();     // `${draftId}/${view}` -> the HTML last drawn on that tab
let shownTab = null;            // { id, view } of the bottom tab #app is showing, if any
let leftTab = null;             // the one this navigation is leaving, until the new page is drawn

function swipeViews(draft) {
  return ['draft', 'leaderboard', ...(hasCutTab(draft) ? ['cut'] : []), 'field'];
}
// Keep a copy of the tab you're leaving, to show beside the page next time you swipe toward it.
function saveTabSnap() {
  if (!shownTab || app.querySelector('.sk-wrap')) return;
  tabSnaps.set(`${shownTab.id}/${shownTab.view}`, app.innerHTML);
}

function swipeBlocked(target) {
  if (document.querySelector('dialog[open]')) return true;
  for (let el = target; el && el !== app; el = el.parentElement) {
    if (el.matches('input, textarea, select, [contenteditable], [data-noswipe], .room')) return true;
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') return true;   // floating buttons and bars
    if (el.scrollWidth > el.clientWidth + 1 && (cs.overflowX === 'auto' || cs.overflowX === 'scroll')) return true;
  }
  return false;
}

// A stand-in page, drawn where #app's content will sit once it's scrolled to the top.
const TAB_TITLE = { draft: 'Draft', leaderboard: 'Standings', cut: 'Projected Cut', field: 'Field' };
function tabGhost(html) {
  const g = document.createElement('div');
  g.className = 'wrap tab-ghost';
  g.setAttribute('aria-hidden', 'true');
  g.inert = true;
  g.innerHTML = html;
  g.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  const r = app.getBoundingClientRect();
  g.style.top = `${r.top + scrollY}px`;
  g.style.left = `${r.left}px`;
  g.style.width = `${r.width}px`;
  document.body.append(g);
  return g;
}
function neighbourGhost(draftId, view) {
  return tabGhost(tabSnaps.get(`${draftId}/${view}`)
    ?? `<div class="hero"><div><h1>${TAB_TITLE[view]}</h1></div></div>${skeleton(6)}`);
}
const slideX = (el, x) => { el.style.transform = `translate3d(${x}px,0,0)`; };
function slideStart() {
  document.documentElement.classList.add('tab-swiping');
  app.style.willChange = 'transform';
}
function slideEnd(ghost) {
  ghost?.remove();
  app.style.transform = '';
  app.style.willChange = '';
  document.documentElement.classList.remove('tab-swiping');
}
const glide = (el, from, to, ms, easing = 'cubic-bezier(.2,.75,.25,1)') =>
  el.animate([{ transform: `translate3d(${from}px,0,0)` }, { transform: `translate3d(${to}px,0,0)` }], { duration: ms, easing, fill: 'forwards' });

// Move the tab bar pill part of the way from one tab to the next, in step with the finger.
function dragNavPill(from, to, p) {
  const nav = $('#bottomnav');
  const pill = $('.navpill', nav);
  if (!pill || !from) return;
  const n = nav.getBoundingClientRect();
  const a = from.getBoundingClientRect();
  const b = (to || from).getBoundingClientRect();
  pill.style.transition = 'none';
  pill.style.transform = `translateX(${a.left - n.left + (b.left - a.left) * p}px)`;
  pill.style.width = `${a.width + (b.width - a.width) * p}px`;
}

// A tap on a bottom tab: the old page goes off one side while the new one comes in from the other.
// Called by showView after the new page is drawn, with the old page's HTML.
let slideRun = null;   // the tap slide in flight, ended at once if another tab comes in on top
function tapSlide(oldHtml, dir) {
  slideRun?.();
  if (!oldHtml || !shownTab || lessMotion.matches || !phoneNav.matches) return;
  const w = innerWidth;
  const ghost = tabGhost(oldHtml);
  slideStart();
  slideX(ghost, 0);
  const a = glide(ghost, 0, -dir * w, 320);
  const b = glide(app, dir * w, 0, 320);
  const finish = () => { if (slideRun !== finish) return; slideRun = null; a.cancel(); b.cancel(); slideEnd(ghost); };
  slideRun = finish;
  b.finished.catch(() => {}).then(finish);
}

// Press and hold a tab, then slide along the bar: the highlight rides under the finger and the
// page changes to whichever tab it's over, sliding in from that side. Letting go stays there.
// A plain tap is untouched. More isn't part of it, as it opens a sheet rather than a page.
// An on-screen log of what the tab bar hears, for checking press and slide on a phone. Tap
// "App Version" in the More menu five times to turn it on or off.
function scrubLog(msg) {
  if (!store.get('scrubDebug')) return;
  let box = $('#scrubDbg');
  if (!box) {
    box = document.createElement('pre');
    box.id = 'scrubDbg';
    box.className = 'scrub-dbg';
    document.body.append(box);
  }
  const t = new Date();
  box.textContent = [`${String(t.getSeconds()).padStart(2, '0')}.${String(t.getMilliseconds()).padStart(3, '0')} ${msg}`, ...box.textContent.split('\n')].slice(0, 14).join('\n');
}

function initTabScrub() {
  const nav = $('#bottomnav');
  const HOLD_MS = 260;
  let s = null;
  const tabs = () => [...nav.querySelectorAll('a[href^="#/d/"]')];
  const placePill = (x) => {
    const pill = $('.navpill', nav);
    const list = tabs();
    if (!pill || !list.length) return;
    const n = nav.getBoundingClientRect();
    const first = list[0].getBoundingClientRect(), last = list[list.length - 1].getBoundingClientRect();
    const w = first.width;
    const left = Math.max(first.left, Math.min(last.right - w, x - w / 2)) - n.left;
    pill.style.transition = 'none';
    pill.style.width = `${w}px`;
    pill.style.transform = `translateX(${left}px)`;
  };
  const under = (x) => tabs().find((a) => { const r = a.getBoundingClientRect(); return x >= r.left && x < r.right; });
  const visit = (x) => {
    const href = under(x)?.getAttribute('href');
    if (!href || href === s.last) return;
    s.last = href;
    scrubLog(`open ${href.split('/').pop()}`);
    haptics.buzz?.('select');
    // The first change goes in the history, so Back returns to where you started; the rest of
    // the slide replaces it rather than leaving a trail of every tab you passed over.
    if (s.pushed) go(href, true); else { s.pushed = true; location.hash = href; }
  };
  const stop = (why) => {
    if (!s) return;
    scrubLog(`stop: ${why}`);
    clearTimeout(s.timer);
    const was = s.on;
    try { if (was && nav.hasPointerCapture(s.id)) nav.releasePointerCapture(s.id); } catch {}
    s = null;
    nav.classList.remove('scrub');
    if (was) moveNavPill(true);
  };
  // Pointer events, with the pointer captured by the bar once the hold kicks in. On an iPhone a
  // touch stops reporting if the element it started on leaves the page, and the bar is redrawn
  // as tabs change; a captured pointer keeps reporting to the bar whatever happens inside it.
  nav.addEventListener('pointerdown', (e) => {
    stop('new press');
    if (e.pointerType === 'mouse' || !e.isPrimary) return;
    const a = e.target.closest('a[href^="#/d/"]');
    if (!a) return;
    s = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, pushed: false, last: nav.querySelector('a.on')?.getAttribute('href') };
    scrubLog(`pointerdown ${e.pointerType} on ${e.target.className || e.target.tagName}`);
    s.timer = setTimeout(() => start('hold'), HOLD_MS);
  });
  // The slide starts on a hold, or straight away when the finger moves sideways along the bar.
  const start = (why) => {
    if (!s || s.on) return;
    clearTimeout(s.timer);
    s.on = true;
    scrubLog(`${why}: sliding on`);
    try { nav.setPointerCapture(s.id); } catch (err) { scrubLog(`capture failed: ${err.message}`); }
    nav.classList.add('scrub');
    haptics.buzz?.('select');
    placePill(s.x);
    visit(s.x);   // holding a different tab opens it straight away
  };
  nav.addEventListener('pointermove', (e) => {
    if (!s || e.pointerId !== s.id) return;
    if (!s.on) {
      const dx = e.clientX - s.x, dy = e.clientY - s.y;
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) start('drag');
      else if (Math.hypot(dx, dy) > 12) { stop('moved off the bar'); return; }
      if (!s.on) return;
    }
    slideAt(e.clientX, 'pointer');
  });
  const slideAt = (x, via) => {
    if (Math.abs(x - s.x) > 1) scrubLog(`move ${via} x=${Math.round(x)}`);
    s.x = x;
    placePill(x);
    visit(x);
  };
  const up = (e) => { if (s && e.pointerId === s.id) stop(e.type); };
  nav.addEventListener('pointerup', up);
  nav.addEventListener('pointercancel', up);
  // Taking the pointer for the bar fires this on the element that held it before (an iPhone
  // holds every touch on the element it began on), and it bubbles up here. Only the bar's own
  // loss ends the slide.
  nav.addEventListener('lostpointercapture', (e) => { if (e.target === nav) up(e); });
  // A second channel for the same finger: if the phone stops sending pointer events, touch
  // events still move the slide along.
  nav.addEventListener('touchmove', (e) => {
    if (!s) return;
    if (!s.on) {
      const t = e.touches[0];
      if (Math.abs(t.clientX - s.x) > 8 && Math.abs(t.clientX - s.x) > Math.abs(t.clientY - s.y)) start('drag (touch)');
      else return;
    }
    if (e.cancelable) e.preventDefault();
    slideAt(e.touches[0].clientX, 'touch');
  }, { passive: false, capture: true });
  nav.addEventListener('touchcancel', () => { if (s?.on) stop('touchcancel'); }, true);
  // The press that turned into a slide shouldn't also land as a tap on the tab it began on.
  let swallow = 0;
  nav.addEventListener('touchend', (e) => { if (s?.on) { swallow = Date.now(); if (e.cancelable) e.preventDefault(); stop('touchend'); } }, { passive: false, capture: true });
  nav.addEventListener('click', (e) => {
    if (Date.now() - swallow < 600 || nav.classList.contains('scrub')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // A long press on a link would otherwise bring up the phone's link menu.
  nav.addEventListener('contextmenu', (e) => e.preventDefault());
}
initTabScrub();

function initTabSwipe() {
  let s = null;
  let frame = 0;

  app.addEventListener('touchstart', (e) => {
    s?.off();
    s = null;
    if (swipeNav || e.touches.length !== 1 || !phoneNav.matches || !swipeEnabled() || document.body.classList.contains('in-room') || !shownTab) return;
    const links = [...document.querySelectorAll('#bottomnav a[href^="#/d/"]')];
    const i = links.findIndex((a) => a.classList.contains('on'));
    if (i < 0 || swipeBlocked(e.target)) return;
    const t = e.touches[0];
    if (t.clientX < 18 || t.clientX > innerWidth - 18) return;
    const views = links.map((a) => a.getAttribute('href').split('/').pop());
    s = { x0: t.clientX, y0: t.clientY, links, i, views, draftId: shownTab.id, lock: null, d: 0, track: [], ghost: null, gi: null };
    // Follow the touch on the element it started on. Fresh scores can redraw the page mid-swipe,
    // and touches on a row that has been swapped out never reach #app or the document, but they
    // do still reach the row itself.
    const el = e.target;
    s.off = () => { el.removeEventListener('touchmove', move); el.removeEventListener('touchend', release); el.removeEventListener('touchcancel', release); };
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', release);
    el.addEventListener('touchcancel', release);
  }, { passive: true });

  // Drawn once per frame, however many touches arrive in it.
  function paint() {
    frame = 0;
    if (!s?.lock || lessMotion.matches) return;
    const w = innerWidth;
    slideX(app, s.d);
    if (s.ghost) slideX(s.ghost, s.d + (s.d < 0 ? w : -w));
    dragNavPill(s.links[s.i], s.next == null ? null : s.links[s.next], Math.min(1, Math.abs(s.d) / w));
  }

  function move(e) {
    if (!s) return;
    const t = e.touches[0];
    const dx = t.clientX - s.x0, dy = t.clientY - s.y0;
    if (!s.lock) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dx) < Math.abs(dy) * 1.3) { s.off(); s = null; return; }   // a scroll, not a swipe
      s.lock = 'x';
      s.x0 = t.clientX - Math.sign(dx) * 2;   // start from here so the page doesn't jump 10px
      slideStart();
    }
    if (e.cancelable) e.preventDefault();      // no scrolling up and down while it's sideways
    let d = t.clientX - s.x0;
    const next = s.i + (d < 0 ? 1 : -1);
    const edge = next < 0 || next >= s.links.length;
    if (edge) d = d / (1 + Math.abs(d) / 60);   // nothing that way: give a little, then resist
    s.d = d;
    s.next = edge ? null : next;
    // The neighbouring page for whichever way the finger is going now.
    if (!lessMotion.matches && s.gi !== s.next) {
      s.ghost?.remove();
      s.ghost = s.next == null ? null : neighbourGhost(s.draftId, s.views[s.next]);
      s.gi = s.next;
    }
    s.track.push([e.timeStamp, t.clientX]);
    if (s.track.length > 6) s.track.shift();
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function release(e) {
    const g = s;
    s = null;
    g?.off();
    if (!g?.lock) return;
    cancelAnimationFrame(frame);
    frame = 0;
    const [t0, x0] = g.track[0] || [0, 0];
    const [t1, x1] = g.track[g.track.length - 1] || [0, 0];
    const v = t1 > t0 ? (x1 - x0) / (t1 - t0) : 0;   // px per ms, sign is direction
    const far = Math.abs(g.d) > innerWidth * SWIPE_COMMIT;
    const flick = Math.abs(v) > SWIPE_FLICK && Math.sign(v) === Math.sign(g.d);
    if (e.type !== 'touchcancel' && g.next != null && (far || flick)) return swipeTo(g, v);
    // Not far enough, or the end of the row: settle back where it was.
    moveNavPill(true);
    if (lessMotion.matches || !g.d) return slideEnd(g.ghost);
    const w = innerWidth;
    if (g.ghost) glide(g.ghost, g.d + (g.d < 0 ? w : -w), g.d < 0 ? w : -w, 280);
    app.style.transform = '';
    glide(app, g.d, 0, 280).finished.catch(() => {}).then(() => { app.getAnimations().forEach((x) => x.cancel()); slideEnd(g.ghost); });
  }

  async function swipeTo(g, v) {
    swipeNav = true;
    const dir = g.d < 0 ? 1 : -1;   // 1: next tab, coming in from the right
    const w = innerWidth;
    const href = g.links[g.next].getAttribute('href');
    try {
      if (!lessMotion.matches) {
        // Carry on at the speed of the flick, easing out, never slower than a short slide.
        const left = w - Math.abs(g.d);
        const ms = Math.round(Math.max(140, Math.min(300, (left / Math.max(Math.abs(v), 1)) * 1.6)));
        app.style.transform = '';
        g.ghost.style.transform = '';
        glide(g.ghost, g.d + dir * w, 0, ms);
        await glide(app, g.d, -dir * w, ms).finished.catch(() => {});
      }
      const before = app.firstElementChild;
      history.pushState(null, '', href);
      const done = route();
      // A tab you've seen before draws straight away. One you haven't shows its skeleton first,
      // and until then the placeholder stays where it is.
      if (app.firstElementChild === before) {
        await Promise.race([done, new Promise((ok) => {
          const mo = new MutationObserver(() => { mo.disconnect(); ok(); });
          mo.observe(app, { childList: true });
          setTimeout(() => { mo.disconnect(); ok(); }, 2000);
        })]).catch(() => {});
      }
      // The real page takes the stand-in's place in the same frame.
      app.getAnimations().forEach((x) => x.cancel());
    } finally {
      swipeNav = false;
      slideEnd(g.ghost);
    }
  }
}
initTabSwipe();

function hasCutTab(draft) {
  if (!draft) return true;
  if (draft.settings) return draft.settings.hasCut !== false;
  if (typeof draft.hasCut === 'boolean') return draft.hasCut;
  const known = loadedDraft?.id === draft.id ? loadedDraft : index.drafts.find((x) => x.id === draft.id);
  if (known?.settings) return known.settings.hasCut !== false;
  return known?.hasCut !== false;
}

// Stats and Past Winners are one section with two halves. The tab goes back to whichever half
// you were last looking at.
let recordsLast = '#/history';
const recordsHref = () => recordsLast;
const recordsSwitch = (active) => `<div class="rec-seg" role="tablist">
  <a class="rs ${active === 'history' ? 'on' : ''}" href="#/history" role="tab" aria-selected="${active === 'history'}">Past Winners</a>
  <a class="rs ${active === 'stats' ? 'on' : ''}" href="#/stats" role="tab" aria-selected="${active === 'stats'}">Stats</a></div>`;

// Top right: your own photo, which opens Account. Before a tournament has loaded in full the
// photo comes from the last one we saw, so it doesn't blink to initials between pages.
const PERSON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="8.5" r="3.6"/><path d="M4.8 20c.9-3.6 3.8-5.6 7.2-5.6s6.3 2 7.2 5.6"/></svg>';
function drawMeButton(draft) {
  const btn = $('#meBtn');
  if (!btn) return;
  const full = draft?.managers ? draft : loadedDraft && draft && loadedDraft.id === draft.id ? loadedDraft : null;
  const saved = store.get('me');
  let inner = `<span class="me-icon">${PERSON_ICON}</span>`;
  let label = 'Account. Not signed in';
  const who = full ? me(full) : null;
  if (who) {
    const m = full.managers.find((x) => x.id === who.managerId);
    store.set('meAvatar', m?.avatar || null);
    inner = mgrFace(full, who.managerId, 'sm');
    label = `Account. Signed in as ${who.name}`;
  } else if (!full && saved?.name) {
    const url = avatarUrl(store.get('meAvatar'));
    inner = url ? `<span class="face sm">${faceImg(url)}</span>` : `<span class="face sm" style="background:var(--bg-2);color:var(--muted)">${esc(initials(saved.name))}</span>`;
    label = `Account. Signed in as ${saved.name}`;
  }
  btn.innerHTML = inner;
  btn.setAttribute('aria-label', label);
  btn.title = label.replace('. ', ': ');
  btn.classList.toggle('on', location.hash.endsWith('/account'));
}

function setTabs(draft, active) {
  if (active === 'room') active = 'draft';
  const t = $('#tabs');
  const links = [];
  if (draft) {
    const base = `#/d/${draft.id}`;
    links.push(['draft', `${base}/draft`, 'Draft']);
    links.push(['leaderboard', `${base}/leaderboard`, 'Standings']);
    if (hasCutTab(draft)) links.push(['cut', `${base}/cut`, 'Cut']);
    links.push(['field', `${base}/field`, 'Field']);
    links.push(['rules', `${base}/rules`, 'Rules']);
  }
  // Home is the logo now, and Past Winners lives inside Stats.
  links.push(['stats', recordsHref(), 'Stats']);
  links.push(['schedule', '#/schedule', 'Schedule']);
  links.push(['admin', '#/admin', 'Admin']);
  const tabOn = active === 'history' ? 'stats' : active;
  t.innerHTML = links.map(([k, href, label]) => `<a href="${href}" class="${k === tabOn ? 'active' : ''}">${label}</a>`).join('');
  if (draft) setPicker(draft.id);
  drawBottomNav(draft, active);
  drawMeButton(draft);
}

function drawBottomNav(draft, active) {
  const nav = $('#bottomnav');
  if (!draft) { nav.innerHTML = ''; nav.dataset.sig = ''; return; }
  const base = `#/d/${draft.id}`;
  const items = [
    ['draft', `${base}/draft`, 'Draft'],
    ['leaderboard', `${base}/leaderboard`, 'Standings'],
    ...(hasCutTab(draft) ? [['cut', `${base}/cut`, 'Cut']] : []),
    ['field', `${base}/field`, 'Field'],
  ];
  // One pill slides between the tabs rather than each tab painting its own background, so the
  // selection travels with the tap instead of blinking from one place to another.
  // Same tabs as last time: just move the selection. Rebuilding the bar would swap out the
  // element under a finger that's sliding along it, and an iPhone then loses track of the touch.
  const sig = items.map(([, href]) => href).join('|');
  const tabsNow = [...nav.querySelectorAll('a[href^="#/d/"]')];
  if (nav.dataset.sig === sig && tabsNow.length === items.length && $('#moreTab', nav)) {
    tabsNow.forEach((a, i) => a.classList.toggle('on', items[i][0] === active));
    $('#moreTab', nav).classList.toggle('on', MORE_VIEWS.includes(active));
    if (!nav.classList.contains('scrub')) moveNavPill();
  } else {
    nav.dataset.sig = sig;
    nav.innerHTML = '<span class="navpill" aria-hidden="true"></span>' + items.map(([k, href, label]) =>
      `<a href="${href}" class="${k === active ? 'on' : ''}" draggable="false">${NAV_ICON[k]}${label}</a>`).join('') +
      `<a href="#" id="moreTab" class="${MORE_VIEWS.includes(active) ? 'on' : ''}" draggable="false">${NAV_ICON.more}More</a>`;
    moveNavPill();
  }
  // While a page is still loading the tab bar is built from a stub, which has no managers on it.
  // Use the last fully loaded tournament in that case, and ignore the tap if there isn't one.
  $('#moreTab').onclick = (e) => {
    e.preventDefault();
    const full = draft.managers ? draft : loadedDraft && loadedDraft.id === draft.id ? loadedDraft : null;
    if (full) showMore(full);
  };
}

// Routing is asynchronous, so two of these can be in the air at once: tap Admin while the home
// page is still fetching and the older run would finish last and throw you back. Each run carries
// a ticket, and only the newest one is allowed to draw.
let routeTicket = 0;
async function route() {
  const ticket = ++routeTicket;
  const stale = () => ticket !== routeTicket;
  clearTimers();
  saveTabSnap();
  leftTab = shownTab;
  shownTab = null;
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  // The draft room is a page of its own: no top bar, no tab bar, nothing but the draft.
  document.body.classList.toggle('in-room', parts[0] === 'd' && parts[2] === 'room');
  syncBarColour();
  window.scrollTo({ top: 0, behavior: 'instant' });
  startPending(parts);
  try {
    if (!parts.length || parts[0] === 'home') {
      await loadIndex();
      if (stale()) return;
      cancelPending();
      if (!index.currentId && !index.drafts.length) return renderEmpty();
      // Draft night and tournament week open straight on the tournament. Between majors the
      // home page has the countdown, the season race and the latest result instead.
      const cur = index.drafts.find((d) => d.id === index.currentId);
      if (!parts.length && cur && cur.status !== 'final') return go(`#/d/${cur.id}`, true);
      setTabs(cur || null, 'home');
      return renderHome();
    }
    if (parts[0] === 'm' && parts[1]) { const stub = await currentDraftStub(); if (stale()) return; cancelPending(); setTabs(stub, 'stats'); return renderProfile(decodeURIComponent(parts[1])); }
    if (parts[0] === 'account') {
      const stub = await currentDraftStub();
      if (stale()) return;
      cancelPending();
      if (!stub) return renderEmpty();
      return go(`#/d/${stub.id}/account`, true);
    }
    if (parts[0] === 'history') { recordsLast = '#/history'; const stub = await currentDraftStub(); if (stale()) return; cancelPending(); setTabs(stub, 'history'); return renderHistory(); }
    if (parts[0] === 'schedule') { const stub = await currentDraftStub(); if (stale()) return; cancelPending(); setTabs(stub, 'schedule'); return renderSchedule(); }
    if (parts[0] === 'stats') { recordsLast = '#/stats'; const stub = await currentDraftStub(); if (stale()) return; cancelPending(); setTabs(stub, 'stats'); return renderStats(); }
    if (parts[0] === 'admin') {
      const stub = await currentDraftStub();
      if (stale()) return;
      cancelPending();
      setTabs(stub, 'admin');
      if (!isAdmin()) return renderLogin();
      if (parts[1] === 'new') return renderCreate();
      if (parts[1] === 'winners') return renderWinnersEditor();
      if (parts[1] === 'usage') return renderUsage();
      if (parts[1]) return renderManage(parts[1]);
      return renderAdminHome();
    }
    if (parts[0] === 'd' && parts[1]) {
      const who = store.get('me')?.name;
      const url = `/draft/${parts[1]}${who ? `?who=${encodeURIComponent(who)}` : ''}`;
      // A tab you have opened before draws from what we already know, with no waiting and no
      // grey bars, then quietly corrects itself if the server has moved on.
      const known = peek(url);
      if (known) {
        cancelPending();
        loadedDraft = known;
        showView(known, parts[2]);
        loadIndex().catch(() => {});
        const sig = (d) => `${d.updatedAt}|${d.picks.length}|${d.status}`;
        api('GET', url).then((fresh) => {
          if (location.hash.replace(/^#\/?/, '').split('/')[1] !== parts[1]) return;
          loadedDraft = fresh;
          if (sig(fresh) !== sig(known)) showView(fresh, parts[2]);
        }).catch(() => {});
        return;
      }
      const [draft] = await Promise.all([api('GET', url), loadIndex()]);
      if (stale()) return;
      cancelPending();
      loadedDraft = draft;
      return showView(draft, parts[2]);
    }
    cancelPending();
    app.innerHTML = '<div class="card pad">Page not found. <a href="#/">Go home</a></div>';
  } catch (e) {
    if (stale()) return;
    cancelPending();
    app.innerHTML = `<div class="notice bad">${esc(e.message)}</div><p><a href="#/">Back to home</a></p>`;
  }
}
let lastView = null;
function showView(draft, want) {
  const live = draft.status === 'setup' || draft.status === 'drafting';
  const view = want || (live ? 'draft' : 'leaderboard');
  const cameFromRoom = lastView === 'room';
  // Moving between two bottom tabs of the same tournament slides, in the bar's order. Anything
  // else, or a swipe that has already slid the page in, keeps the short fade.
  const order = swipeViews(draft);
  const was = leftTab;
  leftTab = null;
  const from = was && was.id === draft.id && was.view !== view ? order.indexOf(was.view) : -1;
  const to = order.indexOf(view);
  const slideDir = !swipeNav && from >= 0 && to >= 0 && swipeEnabled() ? Math.sign(to - from) : 0;
  const oldHtml = slideDir ? tabSnaps.get(`${was.id}/${was.view}`) : null;
  if (view !== lastView && !swipeNav && !slideDir) { app.classList.remove('swap'); void app.offsetWidth; app.classList.add('swap'); }
  lastView = view;
  shownTab = to >= 0 ? { id: draft.id, view } : null;
  if (slideDir) queueMicrotask(() => tapSlide(oldHtml, slideDir));
  setTabs(draft, view === 'sidebet' ? 'leaderboard' : view);
  clearTimers();
  if (view === 'room') return renderDraftRoom(draft);
  if (view === 'draft') {
    // The Draft tab is the lobby. Go into the room and stay there, and that is where the tab
    // puts you next time, until you leave the room. Backing out with the phone's own gesture
    // counts as leaving, otherwise back would put you straight back in.
    if (cameFromRoom) store.del(`inroom:${draft.id}`);
    else if (live && store.get(`inroom:${draft.id}`)) { shownTab = null; return go(`#/d/${draft.id}/room`, true); }
    return renderLobby(draft);
  }
  if (view === 'leaderboard') return renderLeaderboard(draft);
  if (view === 'cut' && draft.settings?.hasCut === false) shownTab = null;
  if (view === 'cut') return draft.settings?.hasCut === false ? go(`#/d/${draft.id}/leaderboard`, true) : renderCut(draft);
  if (view === 'field') return renderField(draft);
  if (view === 'sidebet') return go(`#/d/${draft.id}/leaderboard`, true);
  if (view === 'rules') return renderRules(draft);
  if (view === 'account') return renderAccount(draft);
  app.innerHTML = '<div class="card pad">Page not found. <a href="#/">Go home</a></div>';
}

function go(hash, replace) {
  if (replace) { history.replaceState(null, '', hash); route(); } else location.hash = hash;
}
async function currentDraftStub() {
  if (!index.drafts.length) await loadIndex();
  const sel = $('#draftPicker').value || index.currentId;
  return index.drafts.find((d) => d.id === sel) || null;
}
window.addEventListener('hashchange', route);

// ---------- home page and manager profiles ----------
// The men's majors, Thursday to Sunday. Add next year's when they are announced; the page just
// shows the next one still to come.
const MAJOR_DATES = [
  { name: 'The Masters', start: '2027-04-08', end: '2027-04-11', venue: 'Augusta National' },
  { name: 'PGA Championship', start: '2027-05-20', end: '2027-05-23', venue: 'PGA Frisco' },
  { name: 'U.S. Open', start: '2027-06-17', end: '2027-06-20', venue: 'Pebble Beach' },
  { name: 'The Open', start: '2027-07-15', end: '2027-07-18', venue: 'St Andrews' },
];
const SEASON_POINTS = [10, 6, 4, 3, 2];
// Past Winners writes a shared win as "Walker*/Pete": the first name is enough for a face.
const champName = (w) => String(w || '').split('/')[0].replace('*', '').trim();
const seasonPoints = (rank) => SEASON_POINTS[rank - 1] ?? 1;
const majorKey = (name) => String(name || '').toLowerCase().replace(/^the\s+/, '').replace(/\s+championship$/, '').replace(/[^a-z]/g, '');

// Every manager's finish in every tournament, rebuilt from the head to head pairs the stats
// already carry: key -> Map(tournament id -> { rank, field, name, year }).
function finishesFrom(stats) {
  const out = new Map();
  const put = (key, m, rank) => {
    if (!out.has(key)) out.set(key, new Map());
    out.get(key).set(m.id, { id: m.id, rank, field: m.field, name: m.name, year: m.year });
  };
  (stats.h2h || []).forEach((h) => h.meetings.forEach((m) => { put(h.a, m, m.aRank); put(h.b, m, m.bRank); }));
  return out;
}
function statsFace(avatars, key, name, cls = 'sm') {
  const a = avatars[key];
  const p = ` data-p="${esc(key)}" data-n="${esc(name)}"`;
  return a
    ? `<span class="face ${cls}"${p}>${faceImg(avatarUrl(a))}</span>`
    : `<span class="face ${cls}"${p} style="background:var(--bg-2);color:var(--muted)">${esc(initials(name))}</span>`;
}

// Tap anyone's photo, wherever it is, and their player card slides up: wins, podiums, trophies,
// with a button through to the full profile. A sheet rather than a new page, so it can be
// looked at mid-draft without leaving the room. Pickers, photo editors and admin rows keep
// their own taps.
document.addEventListener('click', (e) => {
  const f = e.target.closest?.('.face[data-p]');
  if (!f || f.closest('dialog, .who-tile, .photo-row, .fee-row, .me-btn, .me-row, .person, .prof-head')) return;
  e.preventDefault();
  e.stopPropagation();
  showPlayerCard(f.dataset.p, f.dataset.n || '');
}, true);

async function showPlayerCard(key, name) {
  const m = $('#sheet');
  m.innerHTML = `<div class="grabber"></div><div class="pc">${skeleton(4)}</div>`;
  if (!m.open) openBottomSheet(m);
  m.onclick = (e) => { if (clickedOutside(m, e)) m.close(); };
  let bundle;
  try { bundle = await api('GET', '/stats'); } catch (e) { $('.pc', m).innerHTML = `<p class="pad muted">${esc(e.message)}</p>`; return; }
  if (!m.open) return;
  const stats = bundle.majors?.tournaments ? bundle.majors : bundle.all || {};
  const all = bundle.all || {};
  const c = (stats.career || []).find((x) => x.key === key) || (all.career || []).find((x) => x.key === key);
  const avatars = bundle.avatars || {};
  const nm = c?.name || name;
  const tile = (v, k) => `<div><b>${v}</b><span>${k}</span></div>`;
  const trophies = c ? (stats.majors?.wins || []).filter((w) => w.key === key) : [];
  const fin = c ? [...(finishesFrom(all).get(key)?.values() || [])].sort((a, b) => b.year - a.year || b.name.localeCompare(a.name)).slice(0, 4) : [];
  const rankCls = (r) => (r === 1 ? 'win' : r <= 3 ? 'pod' : '');
  $('.pc', m).innerHTML = `<div class="pc-head">${statsFace(avatars, key, nm, 'xl')}
      <div><h2>${esc(nm)}</h2><div class="small muted">${c?.years?.length ? `${stats === bundle.majors ? 'Majors' : 'Playing'} since ${Math.min(...c.years)}` : 'No finished tournaments yet'}</div></div></div>
    ${c ? `<div class="prof-tiles">${tile(c.wins, c.wins === 1 ? 'Win' : 'Wins')}${tile(c.podiums, 'Podiums')}${tile(c.played, 'Played')}${tile(c.avgFinish, 'Avg finish')}</div>` : ''}
    ${trophies.length ? `<div class="prof-troph">${trophies.map((t) => `<span>${TROPHY}<b>${t.wins}</b> ${esc(shortMajor(t.major))}</span>`).join('')}</div>` : ''}
    ${fin.length ? `<div class="pc-fin"><div class="tiny muted">Latest finishes</div>${fin.map((r) => `<div class="pf-row"><span class="pf-rank ${rankCls(r.rank)}">${ordinal(r.rank)}</span><span class="pf-nm">${esc(r.name)}</span><span class="tiny muted">of ${r.field}</span></div>`).join('')}</div>` : ''}
    ${c ? `<a class="btn primary pc-go" href="#/m/${encodeURIComponent(key)}">Full profile</a>` : ''}`;
  const go2 = $('.pc-go', m);
  if (go2) go2.onclick = () => m.close();
}

// ---- PGA Tour schedule (from ESPN, through /api/schedule) ----
let scheduleCache = null;
async function loadSchedule() {
  if (scheduleCache && Date.now() - scheduleCache.got < 30 * 60_000) return scheduleCache.data;
  try {
    const data = await api('GET', '/schedule');
    scheduleCache = { got: Date.now(), data };
    return data;
  } catch { return null; }
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const schedDate = (s) => new Date(`${s}T12:00:00`);
function schedRange(e) {
  const a = schedDate(e.start), b = schedDate(e.end);
  const m = (d) => d.toLocaleDateString([], { month: 'short' });
  if (e.start === e.end) return `${m(a)} ${a.getDate()}`;
  return a.getMonth() === b.getMonth() ? `${m(a)} ${a.getDate()} to ${b.getDate()}` : `${m(a)} ${a.getDate()} to ${m(b)} ${b.getDate()}`;
}
// "Live now", "This week" or "Next week" (nothing further out), counted from today's date on this phone.
function schedWhen(e, today = ymd(new Date())) {
  if (e.state === 'in' || (e.start <= today && e.end >= today)) return { k: 'live', t: 'Live now' };
  const days = Math.round((schedDate(e.start) - schedDate(today)) / 86_400_000);
  if (days <= 6) return { k: 'soon', t: days <= 1 ? (days === 1 ? 'Tomorrow' : 'Today') : 'This week' };
  if (days <= 13) return { k: 'soon', t: 'Next week' };
  return { k: '', t: '' };
}
function schedRow(e, { compact = false } = {}) {
  const w = schedWhen(e);
  const a = schedDate(e.start);
  const tag = e.major ? '<span class="sc-tag major">Major</span>' : e.players ? '<span class="sc-tag players">Players</span>' : '';
  return `<a class="sc-row${e.major ? ' is-major' : ''}${w.k === 'live' ? ' is-live' : ''}" href="${esc(e.link)}" target="_blank" rel="noopener">
      <span class="sc-date"><b>${a.getDate()}</b><span>${a.toLocaleDateString([], { month: 'short' })}</span></span>
      <span class="sc-main"><span class="sc-name">${esc(e.name)}</span>
        <span class="sc-sub">${tag}${esc(schedRange(e))}${e.tv && !compact ? ` &middot; ${esc(e.tv.replace(/\//g, ', '))}` : ''}</span></span>
      ${w.t ? `<span class="sc-when ${w.k}">${esc(w.t)}</span>` : ''}
    </a>`;
}
function scheduleHomeCard(sched) {
  const list = sched?.events || [];
  if (!list.length) return '';
  const today = ymd(new Date());
  const next = list.filter((e) => e.end >= today).slice(0, 3);
  if (!next.length) return '';
  return `<section class="card sc-card">
      <div class="sc-head"><span class="home-k">Coming up on Tour</span><a href="#/schedule" class="small">See full schedule &rsaquo;</a></div>
      <div class="sc-list">${next.map((e) => schedRow(e, { compact: true })).join('')}</div>
    </section>`;
}
async function renderSchedule() {
  app.innerHTML = `<div class="stack sched">${skeleton(8)}</div>`;
  const sched = await loadSchedule();
  if (!$('.sched')) return;
  const today = ymd(new Date());
  const list = (sched?.events || []).filter((e) => e.end >= today);
  if (!list.length) {
    app.innerHTML = `<div class="stack sched"><section class="card pad"><h2 style="margin:0 0 6px">PGA Tour schedule</h2><p class="muted small" style="margin:0">The schedule couldn't be loaded from ESPN right now. Try again in a little while.</p></section></div>`;
    return;
  }
  const majors = list.filter((e) => e.major);
  const nextMajor = majors[0];
  const months = new Map();
  for (const e of list) {
    const k = e.start.slice(0, 7);
    if (!months.has(k)) months.set(k, []);
    months.get(k).push(e);
  }
  const monthName = (k) => schedDate(`${k}-01`).toLocaleDateString([], { month: 'long', year: 'numeric' });
  app.innerHTML = `<div class="stack sched">
      <section class="card pad sc-top">
        <h1 style="margin:0">PGA Tour schedule</h1>
        <p class="small muted" style="margin:4px 0 0">${list.length} events to come${nextMajor ? `. Next major: <b>${esc(nextMajor.name.replace(/ Tournament$/, ''))}</b>, ${esc(schedRange(nextMajor))}` : ''}. Tap an event for ESPN's leaderboard.</p>
        <div class="sc-majors">${majors.slice(0, 4).map((e) => `<a href="${esc(e.link)}" target="_blank" rel="noopener" class="sc-mj"><b>${esc(e.name.replace(/ Tournament$/, ''))}</b><span>${esc(schedRange(e))}</span></a>`).join('')}</div>
      </section>
      ${[...months].map(([k, evs]) => `<section class="card sc-card"><div class="sc-head"><h2>${esc(monthName(k))}</h2><span class="tiny muted">${evs.length} ${evs.length === 1 ? 'event' : 'events'}</span></div>
        <div class="sc-list">${evs.map((e) => schedRow(e)).join('')}</div></section>`).join('')}
      <p class="tiny muted" style="text-align:center;margin:4px 0 0">Schedule from ESPN.</p>
    </div>`;
}

async function renderHome() {
  app.innerHTML = `<div class="home stack">${skeleton(6)}</div>`;
  const [bundle, { winners }, sched] = await Promise.all([api('GET', '/stats'), api('GET', '/history'), loadSchedule()]);
  if (!$('.home')) return;
  const stats = bundle.majors?.tournaments ? bundle.majors : bundle.all;
  const avatars = bundle.avatars || {};
  const now = new Date();
  const next = MAJOR_DATES.find((m) => new Date(`${m.end}T23:59:00`) >= now);
  const upcoming = index.drafts.find((d) => !d.historical && d.status !== 'final');
  // The most recent finished tournament: by year, then by when in the season it falls.
  const SEASON_ORDER = { players: 0, masters: 1, pga: 2, usopen: 3, open: 4 };
  const when = (d) => d.year * 100 + (SEASON_ORDER[majorKey(d.major)] ?? 5) + (d.historical ? 0 : 50);
  const lastFinal = index.drafts.filter((d) => d.status === 'final').sort((a, b) => when(b) - when(a))[0];

  // Countdown to the next major, and who won it last time.
  let hero = '';
  if (next) {
    const start = new Date(`${next.start}T12:00:00`);
    const days = Math.max(0, Math.ceil((start - now) / 86_400_000));
    const prev = (winners || []).filter((w) => majorKey(w.tournament) === majorKey(next.name) && w.winner).sort((a, b) => b.year - a.year)[0];
    const fmt = (d) => new Date(`${d}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
    hero = `<section class="card home-next">
        <span class="home-k">Next major</span>
        <h1>${esc(next.name)}</h1>
        <div class="small muted">${fmt(next.start)} to ${fmt(next.end)} &middot; ${esc(next.venue)}</div>
        <div class="home-count"><b>${days}</b><span>${days === 1 ? 'day' : 'days'} to go</span></div>
        ${prev ? `<div class="home-def">${statsFace(avatars, personSlug(champName(prev.winner)), champName(prev.winner), 'sm')}<span>Defending champion: <b>${esc(champName(prev.winner))}</b>, ${esc(prev.year)}</span></div>` : ''}
        ${upcoming ? `<a class="btn primary" href="#/d/${esc(upcoming.id)}">Go to ${esc(upcoming.name)}</a>` : ''}
      </section>`;
  }

  // Season race: points for each finish in this year's majors.
  const year = Math.max(...(stats.years || [now.getFullYear()]));
  const fin = finishesFrom(stats);
  const race = stats.career.map((c) => {
    const rows = [...(fin.get(c.key)?.values() || [])].filter((r) => r.year === year);
    return { ...c, pts: rows.reduce((a, r) => a + seasonPoints(r.rank), 0), n: rows.length, wins: rows.filter((r) => r.rank === 1).length };
  }).filter((r) => r.n).sort((a, b) => b.pts - a.pts || b.wins - a.wins);
  const top = race[0]?.pts || 1;
  const raceCard = race.length ? `<section class="card"><div class="pad" style="padding-bottom:4px"><h2 style="margin:0">${year} season race</h2>
      <p class="tiny muted" style="margin:3px 0 0">10 points for a win, 6 for 2nd, 4 for 3rd, 3, 2, then 1 for playing.</p></div>
      <ol class="race">${race.map((r, i) => `<li><span class="race-n">${i + 1}</span><a href="#/m/${esc(r.key)}" class="race-who">${statsFace(avatars, r.key, r.name)}<b>${esc(r.name)}</b></a>
        <span class="race-bar"><i style="width:${Math.round((r.pts / top) * 100)}%"></i></span><span class="race-pts"><b>${r.pts}</b>${r.wins ? `<span class="tiny muted">${r.wins} ${r.wins === 1 ? 'win' : 'wins'}</span>` : ''}</span></li>`).join('')}</ol></section>` : '';

  // Latest result.
  let latest = '';
  if (lastFinal) {
    // Read the finish order from the stats, which come from the stored final standings, so a
    // tournament missing from the Past Winners list still shows who won it.
    const finAll = finishesFrom(bundle.all || stats);
    const at = (rank) => (bundle.all || stats).career.filter((c) => finAll.get(c.key)?.get(lastFinal.id)?.rank === rank).map((c) => c.name);
    const row = (winners || []).find((x) => x.winner && Number(x.year) === Number(lastFinal.year) && majorKey(x.tournament) === majorKey(lastFinal.major));
    const firsts = at(1);
    const w = firsts.length ? { winner: firsts.join('/'), runnerUp: at(2).join(' and ') || row?.runnerUp } : row;
    const nm = w ? champName(w.winner) : '';
    latest = `<section class="card pad home-last">
        <span class="home-k">Latest result</span>
        ${w ? `<a class="plain row" style="gap:12px;align-items:center" href="#/m/${encodeURIComponent(personSlug(nm))}">${statsFace(avatars, personSlug(nm), nm, 'lg')}
          <div><b class="home-last-nm">${esc(w.winner.replace('*', ''))}</b><div class="small muted">won ${esc(lastFinal.name)}${w.runnerUp ? `, ahead of ${esc(w.runnerUp.replace('*', ''))}` : ''}</div></div></a>` : `<b>${esc(lastFinal.name)}</b>`}
        <a class="btn sm" href="#/d/${esc(lastFinal.id)}/leaderboard">Final standings</a>
      </section>`;
  }

  const comingUp = scheduleHomeCard(sched);
  app.innerHTML = `<div class="home stack">${hero}${comingUp}${raceCard}${latest}
      <div class="home-links"><a class="card pad" href="#/history"><b>Past Winners</b><span class="tiny muted">Every major since 2022</span></a><a class="card pad" href="#/stats"><b>Stats</b><span class="tiny muted">Records and head to head</span></a></div>
    </div>`;
}

async function renderProfile(key) {
  app.innerHTML = `<div class="stack">${skeleton(8)}</div>`;
  const bundle = await api('GET', '/stats');
  const stats = bundle.majors?.tournaments ? bundle.majors : bundle.all;
  const all = bundle.all;
  const c = stats.career.find((x) => x.key === key) || all.career.find((x) => x.key === key);
  if (!c) { app.innerHTML = '<div class="card pad">Nobody by that name. <a href="#/stats">Back to Stats</a></div>'; return; }
  const avatars = bundle.avatars || {};
  const fin = [...(finishesFrom(all).get(key)?.values() || [])].sort((a, b) => b.year - a.year || b.name.localeCompare(a.name));
  const trophies = (stats.majors?.wins || []).filter((w) => w.key === key);
  const dr = (all.drafting || []).find((x) => x.key === key);
  const steal = (all.steals || []).find((x) => x.key === key);
  const bust = (all.busts || []).find((x) => x.key === key);
  const rivals = (all.h2h || []).filter((h) => h.a === key || h.b === key).map((h) => {
    const me1 = h.a === key;
    return { key: me1 ? h.b : h.a, name: me1 ? h.bName : h.aName, w: me1 ? h.aWins : h.bWins, l: me1 ? h.bWins : h.aWins, n: h.meetings.length };
  }).sort((a, b) => b.n - a.n);
  const tile = (v, k) => `<div><b>${v}</b><span>${k}</span></div>`;
  const rankCls = (r) => (r === 1 ? 'win' : r <= 3 ? 'pod' : '');
  app.innerHTML = `<div class="prof stack">
      <section class="card prof-head">
        ${statsFace(avatars, key, c.name, 'xl')}
        <div><h1>${esc(c.name)}</h1><div class="small muted">${c.years?.length ? `${stats === bundle.majors ? 'Majors' : 'Playing'} since ${Math.min(...c.years)}` : ''}</div></div>
      </section>
      <div class="prof-tiles">${tile(c.wins, c.wins === 1 ? 'Win' : 'Wins')}${tile(c.podiums, 'Podiums')}${tile(c.played, 'Played')}${tile(c.avgFinish, 'Avg finish')}${tile(c.rating, 'Rating')}</div>
      ${trophies.length ? `<section class="card pad"><h2 class="lob-h">Trophy case</h2><div class="prof-troph">${trophies.map((t) => `<span>${TROPHY}<b>${t.wins}</b> ${esc(shortMajor(t.major))}</span>`).join('')}</div></section>` : ''}
      <section class="card"><div class="pad" style="padding-bottom:4px"><h2 class="lob-h">Every finish</h2></div>
        <div class="prof-fin">${fin.map((r) => `<a href="#/d/${esc(r.id)}/leaderboard" class="pf-row"><span class="pf-rank ${rankCls(r.rank)}">${ordinal(r.rank)}</span><span class="pf-nm">${esc(r.name)}</span><span class="tiny muted">of ${r.field}</span></a>`).join('') || '<p class="pad muted small">No finished tournaments yet.</p>'}</div></section>
      ${dr ? `<section class="card pad stack"><h2 class="lob-h">As a drafter</h2>
        <div class="prof-tiles sm">${tile(`${dr.cutPct}%`, 'Make the cut')}${tile(`${dr.top10Pct}%`, 'Top 10s')}${tile(dr.avgPlace, 'Avg golfer finish')}${tile(`${dr.firstRoundCutPct}%`, '1st rounders cut')}</div>
        ${steal ? `<div class="small"><b>Best steal:</b> ${esc(steal.golfer)} in round ${steal.round}, who won ${esc(steal.tournament.name)}.</div>` : ''}
        ${bust ? `<div class="small"><b>Worst bust:</b> ${esc(bust.golfer)} in round ${bust.round} of ${esc(bust.tournament.name)}${bust.pos ? `, finished ${esc(bust.pos)}` : ', missed the cut'}.</div>` : ''}
      </section>` : ''}
      ${rivals.length ? `<section class="card"><div class="pad" style="padding-bottom:4px"><h2 class="lob-h">Head to head</h2><p class="tiny muted" style="margin:3px 0 0">Who finished higher, every time they both played.</p></div>
        <div class="prof-fin">${rivals.map((r) => `<a href="#/m/${esc(r.key)}" class="pf-row">${statsFace(avatars, r.key, r.name, 'xs')}<span class="pf-nm">${esc(r.name)}</span><span class="pf-rec ${r.w > r.l ? 'up' : r.w < r.l ? 'down' : ''}">${r.w}-${r.l}</span></a>`).join('')}</div></section>` : ''}
      <div class="row"><a class="btn sm" href="#/stats">All stats</a></div>
    </div>`;
}

function renderEmpty() {
  setTabs(null, '');
  app.innerHTML = `<div class="card pad" style="text-align:center;padding:48px 16px">
    <h1>No tournament yet</h1>
    <p class="muted">The admin can create the first draft.</p>
    <a class="btn primary" href="#/admin">Go to Admin</a></div>`;
}

// ---------- draft room ----------
// Who you are is remembered per person, not per tournament: log in once and the next major
// recognises you by name. The per-tournament key from older versions still works and is migrated.
const personSlug = (name) => String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function me(draft) {
  const old = store.get(`me:${draft.id}`);
  if (old && draft.managers.some((m) => m.id === old.managerId)) {
    const m = draft.managers.find((x) => x.id === old.managerId);
    rememberMe(m.name, old.pin);
    return { ...old, name: m.name };
  }
  const saved = store.get('me');
  if (!saved?.name) return null;
  const m = draft.managers.find((x) => personSlug(x.name) === personSlug(saved.name));
  return m ? { managerId: m.id, pin: saved.pin, name: m.name } : null;
}
const rememberMe = (name, pin) => store.set('me', { name, pin });
function forgetMe(draftId) {
  store.del('me');
  if (draftId) store.del(`me:${draftId}`);
}
const mgrName = (draft, id) => draft.managers.find((m) => m.id === id)?.name || '?';

// Shown at the foot of the More menu, and the string the service worker versions its cache
// with, so uploading a new one is what tells everyone a new version is ready.
const APP_VERSION = '2026.12.10.4';

const SEARCH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';

// iPhones keep fixed things pinned to the full page height, so an open keyboard sits on top of
// the draft panel. Measure what the keyboard covers and let the panel rest above it. Android
// shrinks the page itself, so this comes out as nothing there, which is correct.
let kbNow = 0;   // px of the screen the on-screen keyboard is covering
(() => {
  const vv = window.visualViewport;
  if (!vv) return;
  const sync = () => {
    const covered = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
    kbNow = covered;
    document.documentElement.style.setProperty('--kb', `${covered}px`);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  sync();
})();

// The draft panel rests at one of three heights. Peek leaves the whole board in view with just
// the tabs and filters showing; middle leaves the first three rounds of the board above it; full
// runs up to just under the On the clock banner. They are measured from the screen itself, in
// pixels, so every phone gets the same three rests whatever its height. (They used to be fixed
// fractions of the screen, and on a shorter phone the top one sat above the banner's limit, so
// a drag could never reach it and the panel only ever settled in two places.)
const STOP_COUNT = 3;
let sheetAt = 1;
let sheetDragging = false;
let dsMax = 0;            // how tall the panel may get before it would cover the banner
const sheetStop = () => sheetAt;
function sheetStops() {
  const room = innerHeight - kbNow;
  const full = Math.max(200, Math.min(room - 10, dsMax || room * 0.94));
  const head = ($('#dsHead')?.offsetHeight || 84) + ($('#dsFilters')?.offsetHeight || 52);
  const peek = Math.min(full - 120, head + 52);
  let mid = room * 0.6;
  const board = $('#board');
  const fourth = board && $$('.tb-rd', board)[3];
  // Just short of round 4's top edge, measured as if the board were scrolled to the top, so
  // the rest does not wander about as the board scrolls.
  if (fourth && fourth.offsetHeight) mid = room - (board.getBoundingClientRect().top + fourth.offsetTop + 12);
  mid = Math.max(peek + 60, Math.min(full - 60, mid));
  return [peek, mid, full].map(Math.round);
}
function openSheet(i, animate = true) {
  const el = $('#dsheet');
  if (!el) return;
  sheetAt = Math.max(0, Math.min(STOP_COUNT - 1, i));
  el.classList.toggle('no-anim', !animate);
  // On the root rather than the panel, so the board can pad itself by the same amount and
  // every round stays reachable however high the panel is resting.
  document.documentElement.style.setProperty('--ds-h', `${sheetStops()[sheetAt]}px`);
  el.dataset.stop = sheetAt;
  if (!animate) requestAnimationFrame(() => el.classList.remove('no-anim'));
}
// Once the board and the banner have drawn, the rests can be measured properly.
function refreshSheet() { if (!sheetDragging && $('#dsheet')) openSheet(sheetAt, false); }
addEventListener('resize', refreshSheet);

// Dragging moves the panel with your finger. On release it goes by how fast you were moving:
// a quick flick carries it on to the next rest in that direction, a slow drag settles on the
// nearest one, the way the app's other sheets feel.
let sheetTouchOff = null;
function makeSheetDraggable(el, grab) {
  const FLICK = 0.3;   // px per ms
  let startY = 0, startH = 0, samples = [];
  const curH = () => el.getBoundingClientRect().height;
  const begin = (y) => {
    sheetDragging = true; startY = y; startH = curH();
    samples = [[performance.now(), startH]];
    el.classList.add('dragging');
  };
  const move = (y) => {
    const [peek, , full] = sheetStops();
    let px = startH + (startY - y);
    // Past either end it gives a little, like a rubber band, rather than stopping dead.
    if (px > full) px = full + (px - full) * 0.25;
    if (px < peek) px = peek - (peek - px) * 0.35;
    document.documentElement.style.setProperty('--ds-h', `${Math.round(px)}px`);
    const now = performance.now();
    samples.push([now, px]);
    while (samples.length > 2 && now - samples[0][0] > 100) samples.shift();
  };
  const finish = () => {
    sheetDragging = false;
    el.classList.remove('dragging');
    const h = curH();
    const now = performance.now();
    const [t0, h0] = samples[0] || [now, h];
    const [t1, h1] = samples[samples.length - 1] || [now, h];
    // A finger that stopped before letting go is not a flick.
    const v = now - t1 > 90 || t1 === t0 ? 0 : (h1 - h0) / (t1 - t0);
    const st = sheetStops();
    let best = 0;
    if (v > FLICK) {
      best = st.findIndex((s) => s > h + 8);
      if (best < 0) best = st.length - 1;
    } else if (v < -FLICK) {
      for (let i = st.length - 1; i >= 0; i--) if (st[i] < h - 8) { best = i; break; }
    } else {
      const aim = h + v * 120;
      st.forEach((s, i) => { if (Math.abs(s - aim) < Math.abs(st[best] - aim)) best = i; });
    }
    openSheet(best);
  };
  // A drag still ends in a click, which would fire whatever you let go over.
  const swallowClick = () => {
    const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    el.addEventListener('click', swallow, true);
    setTimeout(() => el.removeEventListener('click', swallow, true), 0);
  };

  // The bar and the tabs. The pointer is captured the moment it lands on the bar, so a quick
  // flick that leaves the bar before the first move still drags. A press that starts on a tab
  // is left alone until it turns into a drag, so a tap is still a tap.
  let pressed = false, moved = false, onTab = false, downY = 0;
  grab.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    pressed = true; moved = false; downY = e.clientY;
    onTab = !!e.target.closest('#viewSeg');
    if (!onTab) {
      try { grab.setPointerCapture(e.pointerId); } catch {}
      e.preventDefault();
    }
  });
  grab.addEventListener('pointermove', (e) => {
    if (!pressed) return;
    if (!moved) {
      if (Math.abs(e.clientY - downY) < 4) return;
      moved = true;
      if (!grab.hasPointerCapture(e.pointerId)) { try { grab.setPointerCapture(e.pointerId); } catch {} }
      begin(downY);
    }
    move(e.clientY);
  });
  const up = (e) => {
    if (!pressed) return;
    pressed = false;
    if (grab.hasPointerCapture(e.pointerId)) grab.releasePointerCapture(e.pointerId);
    // A press that went nowhere: on the bar that steps the height, on a tab it is just a tap.
    if (!moved) { if (!onTab) openSheet(sheetAt === STOP_COUNT - 1 ? 0 : sheetAt + 1); return; }
    if (onTab) swallowClick();
    finish();
  };
  grab.addEventListener('pointerup', up);
  grab.addEventListener('pointercancel', up);

  // The rest of the panel can move it too. The filters strip drags it either way. In the list,
  // pushing up always scrolls the list, at whatever height the panel is resting, and pulling down
  // on a list that is already at its top lowers the panel. Touch events here rather than pointer
  // ones, because only a touchmove can stop the list scrolling once the finger is down.
  // Move and end are heard on the document, not the panel: the list redraws itself on every
  // poll, and a touch whose row was swapped out mid-drag never reported back here, which left
  // the panel stuck to the finger. Any touch that did not start in the panel is ignored.
  let tY = 0, tX = 0, mode = 'off';
  sheetTouchOff?.abort();                 // the last visit to the room's listeners
  sheetTouchOff = new AbortController();
  const signal = sheetTouchOff.signal;
  // If the last touch somehow never reported its end, settle the panel before the next one.
  document.addEventListener('touchstart', () => { if (mode === 'sheet') finish(); mode = 'off'; }, { capture: true, passive: true, signal });
  el.addEventListener('touchstart', (e) => {
    mode = null;
    if (e.touches.length !== 1 || grab.contains(e.target)) { mode = 'off'; return; }
    tY = e.touches[0].clientY; tX = e.touches[0].clientX;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (mode === 'off' || !$('#dsheet')) return;
    const t = e.touches[0];
    if (!mode) {
      const dy = t.clientY - tY, dx = t.clientX - tX;
      if (Math.abs(dy) < 4 && Math.abs(dx) < 4) return;
      if (Math.abs(dx) > Math.abs(dy) || e.target.closest('input')) { mode = 'off'; return; }
      const list = e.target.closest('.list');
      const atTop = !list || list.scrollTop <= 0;
      if (!list || (dy > 0 && atTop)) { mode = 'sheet'; begin(tY); }
      else { mode = 'off'; return; }
    }
    if (e.cancelable) e.preventDefault();
    move(t.clientY);
  }, { passive: false, signal });
  const tEnd = () => {
    if (mode === 'sheet') { swallowClick(); finish(); }
    mode = 'off';
  };
  document.addEventListener('touchend', tEnd, { signal });
  document.addEventListener('touchcancel', tEnd, { signal });
}

// The draft board pans like a grid: a drag goes across or down, never on the diagonal. The
// browser's own scrolling would follow the finger at any angle, so on a touch screen the board
// is moved here instead. The first few pixels of a drag decide the direction and it stays on
// that line until the finger lifts, then glides on and slows down the way native scrolling does.
// Mouse and trackpad are left to the browser.
function lockBoardAxis(box) {
  if (!box) return;
  const DECAY = 0.996;        // velocity kept per ms of glide
  let id = null, axis = null, x0 = 0, y0 = 0, from = 0, samples = [], raf = 0;
  const stopGlide = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };
  const pos = (e) => (axis === 'x' ? e.clientX : e.clientY);
  box.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || id !== null) return;
    stopGlide();
    id = e.pointerId; axis = null; x0 = e.clientX; y0 = e.clientY;
  });
  box.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    if (!axis) {
      const dx = e.clientX - x0, dy = e.clientY - y0;
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      from = axis === 'x' ? box.scrollLeft : box.scrollTop;
      x0 = e.clientX; y0 = e.clientY;
      samples = [];
      try { box.setPointerCapture(id); } catch {}
    }
    const d = pos(e) - (axis === 'x' ? x0 : y0);
    if (axis === 'x') box.scrollLeft = from - d; else box.scrollTop = from - d;
    samples.push([e.timeStamp, pos(e)]);
    while (samples.length > 2 && e.timeStamp - samples[0][0] > 100) samples.shift();
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!axis) return;
    // Stop a tile from treating the end of a drag as a tap.
    const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    box.addEventListener('click', swallow, true);
    setTimeout(() => box.removeEventListener('click', swallow, true), 0);
    if (e.type === 'pointercancel' || samples.length < 2) return;
    const [t0, p0] = samples[0];
    const [t1, p1] = samples[samples.length - 1];
    if (e.timeStamp - t1 > 80 || t1 === t0) return;      // the finger stopped before it lifted
    let v = -(p1 - p0) / (t1 - t0);                        // px per ms, in scroll direction
    const which = axis;
    let last = performance.now();
    let at = which === 'x' ? box.scrollLeft : box.scrollTop;   // kept as a fraction, not rounded
    const step = (now) => {
      const dt = Math.min(32, now - last); last = now;
      at += v * dt;
      if (which === 'x') box.scrollLeft = at; else box.scrollTop = at;
      const got = which === 'x' ? box.scrollLeft : box.scrollTop;
      v *= Math.pow(DECAY, dt);
      // Ran into an edge, or slowed to nothing.
      if (Math.abs(v) < 0.02 || Math.abs(got - at) > 1.5) { raf = 0; return; }
      raf = requestAnimationFrame(step);
    };
    if (Math.abs(v) > 0.1) raf = requestAnimationFrame(step);
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}

// Buttons sitting on the coloured clock banner, which needs its own contrast.
const GHOST = 'style="background:rgba(255,255,255,.15);color:inherit;border-color:rgba(255,255,255,.4)"';

// ---------- the lobby ----------
// What the Draft tab shows before you go in: where the draft stands, how the game is scored,
// who picks when, and one button into the room. The same page after the draft, with the teams
// filled in. Presence is deliberately not reported from here, so a green dot means someone is
// actually in the room.
// After the last pick: who got value and who reached, judged by DraftKings salary, which is the
// nearest thing we have to a consensus ranking. Only drawn when the field has salaries.
function draftRecap(state, m) {
  const paid = state.field.filter((f) => f.salary).sort((a, b) => b.salary - a.salary);
  if (!state.picks.length || paid.length < state.picks.length * 0.6) return '';
  const rank = new Map(paid.map((f, i) => [f.key, { rank: i + 1, salary: f.salary }]));
  const s = state.settings;
  const rows = state.picks.map((p) => {
    const r = rank.get(p.key);
    return r ? { ...p, rank: r.rank, salary: r.salary, diff: p.n - r.rank } : null;
  }).filter(Boolean);
  if (!rows.length) return '';
  const steal = rows.reduce((a, b) => (b.diff > a.diff ? b : a));
  const reach = rows.reduce((a, b) => (b.diff < a.diff ? b : a));
  const GRADES = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C'];
  const teams = state.order.map((id) => {
    const mine = rows.filter((r) => r.managerId === id);
    const payroll = mine.filter((r) => r.round <= s.starters).reduce((a, r) => a + r.salary, 0);
    const best = mine.length ? mine.reduce((a, b) => (b.diff > a.diff ? b : a)) : null;
    return { id, payroll, best };
  }).sort((a, b) => b.payroll - a.payroll);
  teams.forEach((t, i) => { t.grade = GRADES[Math.min(GRADES.length - 1, Math.floor((i / teams.length) * GRADES.length))]; });
  const line = (r) => `${esc(r.name)} went ${ordinal(r.n)}, ${ordinal(r.rank)} by salary`;
  return `<section class="card pad stack recap">
      <h2 class="lob-h">Draft recap</h2>
      <div class="recap-hi">
        <div><span class="tiny muted">Steal of the draft</span><b>${esc(steal.name)}</b><span class="small">${esc(mgrName(state, steal.managerId))} took him ${ordinal(steal.n)}. Salary says ${ordinal(steal.rank)}.</span></div>
        <div><span class="tiny muted">Biggest reach</span><b>${esc(reach.name)}</b><span class="small">${esc(mgrName(state, reach.managerId))} took him ${ordinal(reach.n)}. Salary says ${ordinal(reach.rank)}.</span></div>
      </div>
      <ol class="recap-list">${teams.map((t) => `<li class="${m && m.managerId === t.id ? 'me' : ''}">
          <span class="recap-g">${t.grade}</span>
          ${mgrFace(state, t.id, 'sm')}
          <span class="recap-txt"><b>${esc(mgrName(state, t.id))}</b><span class="tiny muted">Payroll ${fmtSalary(t.payroll)}${t.best && t.best.diff > 0 ? ` &middot; Best value: ${line(t.best)}` : ''}</span></span></li>`).join('')}</ol>
      <p class="tiny muted" style="margin:0">Grades rank each team by the DraftKings salary of its ${s.starters} starters. Just for fun: the golf decides.</p>
    </section>`;
}

function renderLobby(draft) {
  let state = draft;
  app.innerHTML = `
    <div class="hero">
      <div><h1>${esc(draft.name)}</h1></div>
      <div class="row" id="whoami"></div>
    </div>
    <div class="lobby stack" id="lobby"></div>`;

  const enter = () => { store.set(`inroom:${state.id}`, 1); go(`#/d/${state.id}/room`); };

  function drawWho() {
    const m = me(state);
    // Who you are shows as your photo at the top right, which opens Account. Signing out or
    // switching to someone else lives there too. Only a sign in button is needed here.
    $('#whoami').innerHTML = m ? '' : `<button class="btn primary" id="iAm">Manager Login</button>`;
    if ($('#iAm')) $('#iAm').onclick = () => identify(state).then(() => { drawMeButton(state); draw(); });
  }

  function draw() {
    if (!$('#lobby')) return;
    drawWho();
    const s = state.settings;
    const m = me(state);
    const c = state.onClock;
    const live = state.status === 'drafting';
    const paused = state.status === 'setup' && state.picks.length > 0;
    const open = state.status === 'setup' || live;      // draft night, one way or another
    const done = !open;
    const mine = !!(c && m && m.managerId === c.managerId);
    const present = new Set(state.present || []);
    const subs = Math.max(0, s.rounds - s.starters);
    const byMgr = (id) => state.picks.filter((p) => p.managerId === id).sort((a, b) => a.round - b.round);

    const headline = live
      ? (mine ? "You're on the clock" : c ? `On the clock: ${mgrName(state, c.managerId)}` : 'Draft is live')
      : paused ? 'Draft paused' : done ? 'The draft is complete' : 'The draft has not started';
    const note = live
      ? (c ? `Round ${c.round}, pick ${c.pick}${c.round > s.starters ? ', a substitute round' : ''}.${mine ? ' Go in and take your golfer.' : ''}` : '')
      : paused ? `${state.picks.length} picks are safe. The admin is sorting something out and will start it again shortly.`
        : done ? 'The board is final. Go in to look back over it, round by round.'
          : 'Go in now and line up the golfers you want. Your queue is private, and the app can draft from it for you when your turn comes around.';
    const label = done ? 'Draft Results' : mine ? 'Make your pick' : 'Enter the draft room';
    const here = open
      ? `<div class="lob-here">${present.size
        ? `<i class="here"></i>${present.size} of ${state.managers.length} in the room right now`
        : 'Nobody is in the room yet.'}</div>`
      : '';
    const adminRow = isAdmin() && open
      ? `<div class="row" style="gap:8px">${live
        ? `<button class="btn sm" id="pauseDraft" ${GHOST}>Pause the draft</button>`
        : `<button class="btn sm" id="startDraft" ${GHOST}>${paused ? 'Resume' : 'Start the draft'}</button>`}</div>`
      : '';

    const fmt = [
      ['Rounds drafted', `${s.rounds}`],
      ['Golfers who play', `${s.starters}`],
      ['Scores that count', `Best ${s.counting} of ${s.starters}`],
      ['Substitute rounds', subs ? `${subs}` : 'None'],
      ['Missed round', `Counts as ${s.penalty}`],
      ['Cut', s.hasCut === false ? 'No cut' : `Top ${s.cut?.top ?? 65}${s.cut?.ties !== false ? ' and ties' : ''}`],
    ];

    const teams = done && state.picks.length
      ? `<section class="card pad stack">
          <h2 class="lob-h">Teams</h2>
          ${state.order.map((id) => {
            const picks = byMgr(id);
            return `<div class="lob-team ${m && m.managerId === id ? 'me' : ''}">
              <div class="lob-tn">${mgrDot(state, id)}${esc(mgrName(state, id))}</div>
              <div class="small muted">${picks.length ? picks.map((p) => `${esc(p.name)}${p.round > s.starters ? ' <i>sub</i>' : ''}`).join(' &middot; ') : 'Nothing drafted'}</div>
            </div>`;
          }).join('')}
        </section>`
      : '';

    $('#lobby').innerHTML = `
      <section class="card pad lob-enter ${mine ? 'me' : ''}">
        <div class="lob-big">${esc(headline)}</div>
        ${note ? `<div class="small muted">${note}</div>` : ''}
        <div class="row lob-actions ${done ? 'mid' : ''}">
          <button class="btn ${mine ? 'accent' : 'primary'} lob-go" id="enterRoom">${label}</button>
        </div>
        ${here}${adminRow}
      </section>
      ${done ? draftRecap(state, m) : ''}
      ${teams}
      <section class="card pad stack">
        <h2 class="lob-h">Format</h2>
        <div class="lob-grid">${fmt.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>
        <p class="tiny muted" style="margin:0">Snake order: 1 to ${state.managers.length}, then ${state.managers.length} back to 1, and so on.</p>
        <div class="row" style="gap:8px"><a class="btn sm" href="#/d/${state.id}/rules" ${GHOST}>Full rules</a></div>
      </section>
      <section class="card pad stack">
        <h2 class="lob-h">Draft order</h2>
        <ol class="lob-order">${state.order.map((id, i) => {
          const n = byMgr(id).length;
          const you = m && m.managerId === id;
          const onNow = c && c.managerId === id;
          return `<li class="${you ? 'me' : ''} ${onNow ? 'now' : ''}">
            <span class="lob-n2">${i + 1}</span>
            ${mgrFace(state, id, 'sm')}
            <span class="lob-nm">${esc(mgrName(state, id))}${you ? '<i>you</i>' : ''}${open && present.has(id) ? '<i class="here" aria-label="in the draft room"></i>' : ''}</span>
            <span class="lob-n">${onNow && live ? '<b>on the clock</b>' : done || !n ? '' : `${n} of ${s.rounds}`}</span></li>`;
        }).join('')}</ol>
        <p class="tiny muted" style="margin:0">${esc(orderNote(state))}</p>
      </section>`;

    $('#enterRoom').onclick = enter;
    if ($('#startDraft')) $('#startDraft').onclick = () => guard(async () => {
      state = await api('POST', `/admin/draft/${state.id}/status`, { status: 'drafting' });
      toast(paused ? 'Draft is running again.' : 'Draft started.');
      draw();
    });
    if ($('#pauseDraft')) $('#pauseDraft').onclick = () => guard(async () => {
      state = await api('POST', `/admin/draft/${state.id}/status`, { status: 'setup' });
      toast('Draft paused. Nobody can pick until you start it again.');
      draw();
    });
  }

  draw();
  let lastSig = '';
  every(async () => {
    try {
      const d = await api('GET', `/draft/${state.id}`);
      const sig = `${d.updatedAt}|${d.picks.length}|${d.status}|${(d.present || []).join(',')}`;
      if (sig !== lastSig) { lastSig = sig; state = d; draw(); }
    } catch {}
  }, 4000);
}

function renderDraftRoom(draft) {
  let state = draft;
  let search = '';
  // Watchlist: the logged-in manager's starred golfers, in their order. null until loaded.
  let watch = null;
  let watchFor = null;
  let auto = false;   // draft for me from my list
  let view = 'all';
  let filter = 'avail';           // avail | all | gone
  let followed = '';              // the cell the board last scrolled itself to
  let boardHtml = '';             // what the board last drew, so an unchanged poll is a no-op
  const adminLists = {}; // managerId -> { pick, keys } for picking on someone's behalf
  const forms = new Map(); // golfer key -> last five finishes, newest first (null: none on ESPN)
  let formBusy = false;
  app.innerHTML = `
    <div class="room">
      <header class="room-top">
        <button type="button" class="room-x" id="roomClose" aria-label="Leave the draft room">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
        <h2 class="room-name">${esc(draft.name)}</h2>
      </header>
      <div class="room-body">
        <div id="clock"></div>
        <div id="whoami"></div>
        <div class="draft-layout">
          <section class="board-pane"><div class="tb-wrap" id="board"></div></section>
          <section class="card players draftsheet" id="dsheet">
            <div class="ds-head" id="dsHead">
              <button type="button" class="ds-grab" id="dsGrab" aria-label="Resize the panel"></button>
              <div class="seg ds-seg" id="viewSeg">
                <button type="button" data-view="all" class="on">Players</button>
                <button type="button" data-view="mine">Queue <span id="watchCount"></span></button>
                <button type="button" data-view="team">Team</button>
              </div>
            </div>
            <div class="ds-filters" id="dsFilters">
              <button type="button" class="ds-search" id="searchBtn" aria-label="Search golfers">${SEARCH_ICON}</button>
              <input id="search" type="search" placeholder="Search golfers" autocomplete="off" hidden />
              <div class="ds-pills" id="dsPills"></div>
            </div>
            <div class="list" id="plist"></div>
          </section>
        </div>
      </div>
    </div>`;

  // Leaving the room puts you back in the lobby, and keeps you there next time.
  $('#roomClose').onclick = () => { store.del(`inroom:${state.id}`); go(`#/d/${state.id}/draft`); };

  openSheet(draft.status === 'setup' || draft.status === 'drafting' ? 1 : 0, false);
  // The bar and the Players/Queue/Team row are both drag surfaces, so there is a wide strip to
  // pull on. A tap on a tab still just changes tab.
  makeSheetDraggable($('#dsheet'), $('#dsHead'));
  lockBoardAxis($('#board'));
  // More form as the list scrolls, whichever box is doing the scrolling.
  {
    let t = 0;
    const later = () => { clearTimeout(t); t = setTimeout(wantForms, 180); };
    $('#plist').addEventListener('scroll', later, { passive: true });
    $('#dsheet')?.addEventListener('scroll', later, { passive: true, capture: true });
  }
  // Tap a pick to react to it. A pan of the board is not a tap.
  {
    const board = $('#board');
    let down = null;
    board.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    board.addEventListener('click', (e) => {
      const t = e.target.closest('.tb-tile.took[data-n]');
      if (!t) return;
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 8) return;
      reactSheet(Number(t.dataset.n));
    });
  }
  function reactSheet(n) {
    const sh = $('#sheet');
    let order = null;     // fixed while the sheet is open, so a tap never moves the buttons
    const draw = () => {
      const p = state.picks.find((x) => x.n === n);
      if (!p) { sh.close(); return; }
      const who = me(state);
      const myName = who && mgrName(state, who.managerId);
      const rx = p.rx || {};
      sh.innerHTML = `<div class="grabber"></div>
        <h4>${esc(p.name)}</h4><div class="rx-body">
        <div class="tiny muted rx-sub">Pick ${p.n}, round ${p.round}, by ${esc(mgrName(state, p.managerId))}</div>
        <div class="rx-row">${(order ||= rxOrder(state, myName)).map((emo) => {
          const names = rx[emo] || [];
          return `<button class="rx-btn ${myName && names.includes(myName) ? 'on' : ''}" data-emo="${emo}" ${who ? '' : 'disabled'}><span class="rx-e">${emo}</span><span class="rx-c">${names.length || ''}</span></button>`;
        }).join('')}</div>
        <div class="tiny muted rx-who">${Object.entries(rx).map(([emo, names]) => `${emo} ${names.map(esc).join(', ')}`).join('<br>') || 'No reactions yet.'}</div></div>
        <div class="sheet-foot">${who ? '' : '<button class="btn primary" data-act="signin">Sign in to react</button>'}<button class="btn" data-act="close">Close</button></div>`;
      $$('[data-emo]', sh).forEach((b) => (b.onclick = () => guard(async () => {
        b.disabled = true;
        if (!b.classList.contains('on')) rxUsed(myName, b.dataset.emo);
        state = await api('POST', `/draft/${state.id}/react`, { managerId: who.managerId, pin: who.pin, n, emoji: b.dataset.emo });
        drawBoard();
        draw();
      })));
      const si = $('[data-act="signin"]', sh);
      if (si) si.onclick = () => { sh.close(); identify(state).then((ok) => { drawAll(); if (ok) reactSheet(n); }); };
      $('[data-act="close"]', sh).onclick = () => sh.close();
    };
    draw();
    openBottomSheet(sh);
    sh.onclick = (e) => { if (clickedOutside(sh, e)) sh.close(); };
  }
  $('#search').oninput = (e) => { search = e.target.value.toLowerCase(); drawPlayers(); };
  $('#searchBtn').onclick = () => {
    const box = $('#search');
    box.hidden = !box.hidden;
    $('#dsFilters').classList.toggle('searching', !box.hidden);
    if (box.hidden) { box.value = ''; search = ''; drawPlayers(); return; }
    openSheet(2, false);
    void $('#dsheet').offsetHeight;      // settle the new height before the keyboard appears
    box.focus();
  };
  // However the box gets focus, the panel goes to the top first.
  $('#search').addEventListener('focus', () => {
    if (sheetStop() === STOP_COUNT - 1) return;
    openSheet(STOP_COUNT - 1, false);
    void $('#dsheet').offsetHeight;
  });
  $$('#viewSeg button').forEach((b) => (b.onclick = () => {
    view = b.dataset.view;
    $$('#viewSeg button').forEach((x) => x.classList.toggle('on', x === b));
    openSheet(Math.max(1, sheetStop()));
    drawPlayers();
  }));

  async function loadWatch() {
    const m = me(state);
    if (!m) { watch = null; watchFor = null; return; }
    if (watchFor === m.managerId && watch) return;
    watchFor = m.managerId;
    try {
      const r = await api('POST', `/draft/${state.id}/watchlist`, { managerId: m.managerId, pin: m.pin });
      watch = r.keys;
      auto = !!r.auto;
    } catch (e) {
      watch = [];
      toast(e.message);
    }
    drawPlayers();
    drawClock();
  }
  let saveTimer;
  function saveWatch() {
    clearTimeout(saveTimer);
    const m = me(state);
    if (!m) return;
    saveTimer = setTimeout(() => {
      api('POST', `/draft/${state.id}/watchlist`, { managerId: m.managerId, pin: m.pin, keys: watch }).catch((e) => toast(`Couldn't save your list: ${e.message}`));
    }, 400);
  }
  // Switching this on saves straight away rather than on the usual delay, because it can take a
  // pick the moment it lands. Turning it on while you are already up drafts for you right now.
  function setAuto(on) {
    const m = me(state);
    if (!m) return;
    auto = on;
    drawPlayers();
    drawClock();
    clearTimeout(saveTimer);
    api('POST', `/draft/${state.id}/watchlist`, { managerId: m.managerId, pin: m.pin, keys: watch, auto: on }).then(
      async () => {
        toast(on ? 'Auto draft is on.' : 'Auto draft is off.');
        // It may have taken a pick on the way, so pull the draft again rather than wait for the poll.
        if (on) try { state = await api('GET', `/draft/${state.id}`); drawAll(); } catch {}
      },
      (e) => { auto = !on; drawPlayers(); drawClock(); toast(e.message); },
    );
  }
  function toggleWatch(key) {
    if (!watch) return;
    const i = watch.indexOf(key);
    if (i >= 0) watch.splice(i, 1);
    else watch.push(key);
    saveWatch();
    drawPlayers();
    drawClock();
  }
  function moveWatch(key, dir) {
    const i = watch.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= watch.length) return;
    [watch[i], watch[j]] = [watch[j], watch[i]];
    saveWatch();
    drawPlayers();
    drawClock();
  }
  // First golfer on a list nobody has drafted yet
  const topAvailable = (keys) => {
    const taken = new Set(state.picks.map((p) => p.key));
    const k = (keys || []).find((x) => !taken.has(x));
    return k ? state.field.find((g) => g.key === k) : null;
  };

  // Signed in, the room says nothing about who you are: the clock banner and your own column
  // on the board do that, and the space is better spent on the draft. Signed out, there has to
  // be a way in, so that is all this strip is for.
  function drawWho() {
    const el = $('#whoami');
    if (!el) return;
    if (me(state)) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    el.className = 'room-signin';
    el.innerHTML = `<span>Sign in to draft and build a queue.</span><button class="btn sm primary" id="iAm">Sign in</button>`;
    $('#iAm').onclick = () => identify(state).then(drawAll);
  }
  function drawClock() {
    if (!$('#clock')) return;      // the user has navigated away
    const c = state.onClock;
    const m = me(state);
    const el = $('#clock');
    // Auto draft is easy to switch on and then forget about, so the banner says so from
    // whichever tab you are on, with the way to switch it off right there.
    const autoRow = m && auto && state.status !== 'final'
      ? `<div class="autorow"><span>You are on auto draft</span><button class="btn sm" id="autoOff" ${GHOST}>Turn off</button></div>`
      : '';
    if (state.status === 'setup') {
      // Picks already on the board means this is a pause, not a draft that has yet to begin.
      const paused = state.picks.length > 0;
      el.innerHTML = `<div class="clock"><div class="clock-main"><div class="big">${paused ? 'Draft paused' : "Draft hasn't started"}</div><div class="small">${paused
        ? `${state.picks.length} picks are safe. The admin is sorting something out and will start it again shortly.`
        : 'The admin will open the draft when everyone is ready.'} This page updates on its own.</div>${autoRow}</div>
        ${isAdmin() ? `<div class="row" style="gap:8px"><span class="admin-wide"><button class="btn sm" id="startDraft" ${GHOST}>${paused ? 'Resume' : 'Start draft'}</button></span><button type="button" class="gear" id="adminGear" aria-label="Draft controls">${GEAR_ICON}</button></div>` : ''}</div>`;
      if ($('#startDraft')) $('#startDraft').onclick = () => guard(async () => {
        state = await api('POST', `/admin/draft/${state.id}/status`, { status: 'drafting' });
        toast(paused ? 'Draft is running again.' : 'Draft started.');
        drawAll();
      });
    } else if (c) {
      const mine = m && m.managerId === c.managerId;
      // One tap from the top of a list: your own when it's your turn, or (admin) the list of whoever is up.
      let quick = '';
      if (mine && watch) {
        const g = topAvailable(watch);
        quick = g
          ? `<div class="quick">${auto ? '<span class="small">Auto draft is on, taking</span>' : '<span class="small">Top of your list</span>'}<button class="btn accent" data-quick="${esc(g.key)}">Draft ${esc(g.name)}</button></div>`
          : watch.length
            ? `<div class="quick small">Everyone on your list is gone${auto ? ', so auto draft has nothing to take' : ''}.</div>`
            : '';
      } else if (!mine && isAdmin()) {
        const cached = adminLists[c.managerId];
        if (!cached || cached.pick !== c.pick) {
          adminLists[c.managerId] = { pick: c.pick, keys: null };
          api('GET', `/admin/draft/${state.id}/watchlist/${c.managerId}`).then((r) => { adminLists[c.managerId].keys = r.keys; drawClock(); }).catch(() => {});
        }
        const g = cached?.keys ? topAvailable(cached.keys) : null;
        if (g) quick = `<div class="quick"><span class="small">Top of ${esc(mgrName(state, c.managerId))}'s list</span><button class="btn accent" data-quick="${esc(g.key)}">Pick ${esc(g.name)} for them</button></div>`;
      }
      el.innerHTML = `<div class="clock ${mine ? 'me' : ''}"><div class="clock-main"><div class="small">Round ${c.round}, pick ${c.pick}${c.round > state.settings.starters ? ' (substitute round)' : ''}</div><div class="big">${mine ? "You're on the clock" : `On the clock: ${esc(mgrName(state, c.managerId))}`}</div>${autoRow}</div>
        <div class="row" style="gap:8px">${quick}${isAdmin() ? `<span class="admin-wide"><button class="btn sm" id="nudge" ${GHOST}>Nudge</button><button class="btn sm" id="pauseDraft" ${GHOST}>Pause</button><button class="btn sm" id="undo" ${GHOST}>Undo last pick</button></span><button type="button" class="gear" id="adminGear" aria-label="Draft controls">${GEAR_ICON}</button>` : ''}</div></div>`;
      if ($('#pauseDraft')) $('#pauseDraft').onclick = () => guard(async () => {
        state = await api('POST', `/admin/draft/${state.id}/status`, { status: 'setup' });
        toast('Draft paused. Nobody can pick until you start it again.');
        drawAll();
      });
      $$('[data-quick]', el).forEach((b) => (b.onclick = () => pick(b.dataset.quick)));
      if ($('#nudge')) $('#nudge').onclick = () => guard(async () => {
        const r = await api('POST', `/admin/draft/${state.id}/nudge`);
        toast(r.sent ? `Nudged ${r.name}.` : `${r.name} has no device signed up for notifications.`);
      });
      if ($('#undo')) $('#undo').onclick = () => guard(async () => { if (await confirmBox('Undo last pick?', 'This removes the most recent pick.', 'Undo')) { state = await api('POST', `/admin/draft/${state.id}/undo`); drawAll(); } });
    } else {
      el.innerHTML = `<div class="clock"><div class="clock-main"><div class="big">The draft is complete</div><div class="small">Good luck, everyone.</div></div><a class="btn accent" href="#/d/${state.id}/leaderboard">View leaderboard</a></div>`;
    }
    if ($('#autoOff')) $('#autoOff').onclick = () => setAuto(false);
    if ($('#adminGear')) $('#adminGear').onclick = () => adminMenu();
    // However high the panel is pulled, it stops short of the banner: who is on the clock is
    // the one thing in the room that should never be covered up.
    const box = el.getBoundingClientRect();
    if (box.height) {
      dsMax = Math.max(220, Math.round(innerHeight - box.bottom - 8));
      document.documentElement.style.setProperty('--ds-max', `${dsMax}px`);
    }
  }
  // Last five finishes under each name, fetched a screenful at a time as the list scrolls.
  function formChips(key) {
    if (!forms.has(key)) return '';
    const f = forms.get(key);
    if (!f || !f.length) return '<span class="fm-none">No recent results</span>';
    return `<span class="fm-l">Form</span>${f.map((p) => {
      const n = parseInt(String(p).replace(/^T/, ''), 10);
      const cls = Number.isNaN(n) ? 'mc' : n === 1 ? 'win' : n <= 10 ? 't10' : n <= 25 ? 't25' : '';
      return `<span class="fm ${cls}">${esc(Number.isNaN(n) ? String(p).slice(0, 3) : p)}</span>`;
    }).join('')}`;
  }
  async function wantForms() {
    if (formBusy) return;
    const list = $('#plist');
    if (!list) return;
    const box = list.getBoundingClientRect();
    const keys = [...new Set($$('[data-form]', list).filter((el) => {
      if (forms.has(el.dataset.form)) return false;
      const r = (el.closest('.ds-row') || el).getBoundingClientRect();
      return r.bottom > box.top - 200 && r.top < Math.max(box.bottom, innerHeight) + 400;
    }).map((el) => el.dataset.form))].slice(0, 30);
    if (!keys.length) return;
    formBusy = true;
    let more = false;
    try {
      const r = await api('GET', `/draft/${state.id}/forms?keys=${keys.map(encodeURIComponent).join(',')}`);
      keys.forEach((k) => { if (k in r.forms) forms.set(k, r.forms[k]); else more = true; });
      $$('#plist [data-form]').forEach((el) => { if (forms.has(el.dataset.form) && !el.innerHTML) el.innerHTML = formChips(el.dataset.form); });
    } catch { more = false; }
    formBusy = false;
    if (more) setTimeout(wantForms, 300);
  }

  function drawPlayers() {
    const list = $('#plist');
    if (!list) return;
    const taken = new Map(state.picks.map((p) => [p.key, p]));
    const c = state.onClock;
    const m = me(state);
    const canPick = c && (isAdmin() || (m && m.managerId === c.managerId));
    const starred = new Set(watch || []);
    const canStar = !!m && !!watch && state.status !== 'final';
    const left = (watch || []).filter((k) => !taken.has(k)).length;
    $('#watchCount').textContent = watch && watch.length ? `(${left})` : '';

    // The counts live on the pills, the way the positions do on a football draft board.
    const availN = state.field.length - taken.size;
    $('#dsFilters').hidden = view !== 'all';
    if (view === 'all') {
      $('#dsPills').innerHTML = [
        ['avail', 'Available', availN],
        ['all', 'All', state.field.length],
        ['gone', 'Drafted', taken.size],
      ].map(([k, label, n]) => `<button type="button" class="ds-pill ${filter === k ? 'on' : ''}" data-filter="${k}"><b>${label}</b><span>${n}</span></button>`).join('');
      $$('#dsPills [data-filter]').forEach((b) => (b.onclick = () => { filter = b.dataset.filter; drawPlayers(); }));
    }

    const matchSearch = (g) => !search || g.name.toLowerCase().includes(search);
    // No star on someone already drafted: you cannot queue him, and offering it reads as a bug.
    // The Queue keeps its stars so you can clear out whoever got taken.
    const star = (g, always = false) => (canStar && (always || !taken.has(g.key)) ? `<button type="button" class="star ${starred.has(g.key) ? 'on' : ''}" data-star="${esc(g.key)}" aria-label="${starred.has(g.key) ? 'Remove from my queue' : 'Add to my queue'}">${starred.has(g.key) ? '&#9733;' : '&#9734;'}</button>` : '');
    // Right-hand side of a row: the Draft button, or who took him and in which round.
    const action = (g) => {
      const t = taken.get(g.key);
      if (!t) return `<button class="btn sm ${canPick ? 'primary' : ''} ds-draft" data-pick="${esc(g.key)}" ${canPick ? '' : 'disabled'}>Draft</button>`;
      const [bg, fg] = mgrColor(state, t.managerId);
      return `<span class="tookby" style="background:${bg};color:${fg}">${esc(mgrName(state, t.managerId))}<b>R${t.round}</b></span>`;
    };
    // Under the name: Thursday tee time and the DraftKings salary, the two things we actually know.
    const meta = (g) => {
      const bits = [];
      if (g.teeTime) bits.push(`<span class="tee">${esc(fmtTee(g.teeTime))}</span>`);
      if (state.showSalaries !== false && g.salary) bits.push(`<span class="sal">${fmtSalary(g.salary)}</span>`);
      return (bits.length ? `<span class="ds-meta">${bits.join('')}</span>` : '')
        + (g.espnId ? `<span class="ds-form" data-form="${esc(g.key)}">${formChips(g.key)}</span>` : '');
    };
    // Tapping the name opens the golfer: their form before the tournament starts, their card
    // once it has. Only for golfers ESPN knows about, so nothing looks tappable when it is not.
    const nameCell = (g, fallbackName) => {
      const nm = esc(fallbackName || g.name);
      return g.espnId
        ? `<span class="nm tap" role="button" tabindex="0" data-golfer="${esc(g.key)}" data-gname="${nm}">${nm}</span>`
        : `<span class="nm">${nm}</span>`;
    };
    const row = (g, n, extra = '', keepStar = false) => `<div class="player ds-row ${taken.has(g.key) ? 'gone' : ''}">
      <span class="ds-n">${n ?? ''}</span>
      <span class="ds-name">${nameCell(g)}${meta(g)}</span>
      ${extra}${star(g, keepStar)}${action(g)}</div>`;
    const empty = (text) => `<div class="pad muted small">${text}</div>`;

    if (view === 'mine') {
      if (!m) { list.innerHTML = empty('Sign in as a manager to build a queue. Star the golfers you want, put them in order, and when your turn comes the top one is a single tap away. Nobody else can see it.'); return; }
      if (!watch) { list.innerHTML = `<div class="sk-wrap">${Array.from({ length: 4 }, (_, i) => `<div class="sk" style="width:${[88, 72, 80, 66][i]}%"></div>`).join('')}</div>`; return; }
      const rows = watch.map((k) => state.field.find((g) => g.key === k)).filter(Boolean);
      let rank = 0;
      const autoRow = state.status === 'final' ? '' : `<label class="switchrow">
        <span><span class="st">Draft for me automatically</span><span class="sd">When your turn comes up, the app takes the top golfer still available on this queue. Works with your phone closed.</span></span>
        <input type="checkbox" id="autoDraft" role="switch" ${auto ? 'checked' : ''} ${watch.length ? '' : 'disabled'} />
      </label>`;
      list.innerHTML = autoRow + (rows.length
        ? rows.map((g) => {
            const i = watch.indexOf(g.key);
            const moves = `<span class="reorder"><button type="button" data-up="${esc(g.key)}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">&#9650;</button><button type="button" data-down="${esc(g.key)}" ${i === watch.length - 1 ? 'disabled' : ''} aria-label="Move down">&#9660;</button></span>`;
            return row(g, taken.has(g.key) ? '' : ++rank, moves, true);
          }).join('')
        : empty('Your queue is empty. Tap the star on any golfer under Players to add him.'));
      if ($('#autoDraft')) $('#autoDraft').onchange = (e) => setAuto(e.target.checked);
    } else if (view === 'team') {
      if (!m) { list.innerHTML = empty('Sign in as a manager to see your team.'); return; }
      const mine = state.picks.filter((p) => p.managerId === m.managerId).sort((a, b) => a.round - b.round);
      const starters = state.settings.starters;
      list.innerHTML = mine.length
        ? mine.map((p) => {
            const g = state.field.find((f) => f.key === p.key) || p;
            return `<div class="player ds-row">
              <span class="ds-n">${p.round > starters ? 'SUB' : p.round}</span>
              <span class="ds-name">${nameCell(g.key ? g : { key: p.key, espnId: p.espnId }, p.name)}${meta(g)}</span>
              <span class="tiny muted">pick ${p.n}</span></div>`;
          }).join('')
        : empty(`Nothing drafted yet. Your picks show up here as they happen.`);
    } else {
      // Typing a name searches the whole field. The filter pills are hidden while the search
      // box is open, and "no golfers match" for someone who is simply already drafted is a
      // worse answer than showing him with the name of whoever took him.
      const rows = state.field
        .filter((g) => (search ? true : filter === 'all' ? true : filter === 'gone' ? taken.has(g.key) : !taken.has(g.key)))
        .filter(matchSearch);
      list.innerHTML = rows.length
        ? rows.map((g, i) => row(g, i + 1)).join('')
        : empty(state.field.length ? 'No golfers match.' : 'The field has not been loaded yet.');
    }
    wantForms();
    $$('#plist [data-golfer]').forEach((b) => {
      const open = () => showGolfer(state, b.dataset.golfer, b.dataset.gname, null);
      b.onclick = open;
      b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
    });
    $$('#plist [data-pick]').forEach((b) => (b.onclick = () => pick(b.dataset.pick)));
    $$('#plist [data-star]').forEach((b) => (b.onclick = () => toggleWatch(b.dataset.star)));
    $$('#plist [data-up]').forEach((b) => (b.onclick = () => moveWatch(b.dataset.up, -1)));
    $$('#plist [data-down]').forEach((b) => (b.onclick = () => moveWatch(b.dataset.down, 1)));
  }

  // The board as tiles: a column per manager in draft order, a row per round, one tile per
  // pick. The manager row and the round rail stay put while the rest scrolls, so you can
  // always tell whose column you are looking at.
  function tileBoard() {
    const n = state.order.length;
    const byCell = new Map(state.picks.map((p) => [`${p.round}:${p.managerId}`, p]));
    const m = me(state);
    const c = state.onClock;
    const present = new Set(state.present || []);
    const liveDraft = state.status === 'setup' || state.status === 'drafting';
    // Two lines rather than an initial: first name on top, the rest underneath.
    const split = (name) => {
      const bits = String(name).replace(/\s*\(a\)$/, '').trim().split(/\s+/);
      return bits.length > 1 ? [bits[0], bits.slice(1).join(' ')] : ['', bits[0] || name];
    };
    let html = `<div class="tb" style="--cols:${n}"><div class="tb-cnr"></div>`;
    state.order.forEach((id) => {
      const name = mgrName(state, id);
      html += `<div class="tb-mgr ${m && m.managerId === id ? 'me' : ''}">
        ${mgrFace(state, id, 'sm')}
        <span class="tb-nm">${esc(name)}${liveDraft && present.has(id) ? '<i class="here" aria-label="in the draft room"></i>' : ''}</span></div>`;
    });
    for (let r = 1; r <= state.settings.rounds; r++) {
      const sub = r > state.settings.starters;
      html += `<div class="tb-rd ${sub ? 'sub' : ''}">${r}${sub ? '<i>sub</i>' : ''}</div>`;
      state.order.forEach((id, slot) => {
        const p = byCell.get(`${r}:${id}`);
        const pickNo = (r - 1) * n + (r % 2 === 1 ? slot : n - 1 - slot) + 1;
        const now = c && c.round === r && c.managerId === id;
        const mineCell = m && m.managerId === id;
        const [bg] = mgrColor(state, id);
        if (p) {
          const g = state.field.find((f) => f.key === p.key);
          const [first, last] = split(p.name);
          html += `<div class="tb-tile took ${mineCell ? 'mine' : ''}" style="--mgr:${bg}" data-n="${p.n}">
            <span class="tb-top"><span class="tb-first">${esc(first)}</span><span class="tb-pk">${pickNo}</span></span>
            <span class="tb-last">${esc(last)}</span>
            ${g?.teeTime ? `<span class="tb-tee">${esc(rxBadge(p) ? fmtTee(g.teeTime).replace(/^\w+ /, '') : fmtTee(g.teeTime))}</span>` : ''}${rxBadge(p)}</div>`;
        } else if (now) {
          html += `<div class="tb-tile now"><span class="tb-top"><span></span><span class="tb-pk">${pickNo}</span></span><span class="tb-on">On the clock</span></div>`;
        } else {
          html += `<div class="tb-tile open ${mineCell ? 'mine' : ''}" style="--mgr:${bg}"><span class="tb-top"><span></span><span class="tb-pk">${pickNo}</span></span></div>`;
        }
      });
    }
    return html + '</div>';
  }

  function drawBoard() {
    const el = $('#board');
    if (el) {
      // Only touch the page when the board actually changed. Redrawing it on every poll threw
      // away the photos in the manager row and made them blink back in.
      const html = tileBoard();
      if (html !== boardHtml) {
        boardHtml = html;
        const keepLeft = el.scrollLeft;
        const keepTop = el.scrollTop;
        el.innerHTML = html;
        el.scrollLeft = keepLeft;
        el.scrollTop = keepTop;
      }
    }
    const liveDraft = state.status === 'setup' || state.status === 'drafting';
    // Follow the clock, but only when it moves. Between picks the board stays where you put it.
    const c = state.onClock;
    const key = liveDraft && c ? `${c.round}:${c.managerId}` : '';
    if (el && key && key !== followed) { followed = key; centreOnClock(el); }
    // A golfer landing on the board gets a burst, for everyone in the room, so a pick made
    // while you were looking at the player list still catches your eye. Not on first load.
    const top = state.picks.length ? state.picks[state.picks.length - 1].n : 0;
    if (el && landedUpTo !== null && top > landedUpTo) {
      const fresh = state.picks.filter((p) => p.n > landedUpTo).slice(-3);
      requestAnimationFrame(() => fresh.forEach((p, i) => setTimeout(() => landBurst(el, p.n), i * 220)));
    }
    landedUpTo = top;
  }
  let landedUpTo = null;
  function landBurst(box, n) {
    const tile = box.querySelector(`.tb-tile.took[data-n="${n}"]`);
    if (!tile) return;
    tile.classList.remove('landed'); void tile.offsetWidth; tile.classList.add('landed');
    tile.addEventListener('animationend', (e) => { if (e.animationName === (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'tbflash' : 'tbglow')) tile.classList.remove('landed'); });
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // The ring and sparks sit in their own layer over the page, because the board clips
    // anything that spills out of a tile. Skipped if the tile is out of sight or under the panel.
    const r = tile.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const sheet = $('#dsheet')?.getBoundingClientRect();
    const floor = Math.min(b.bottom, sheet && sheet.top > b.top ? sheet.top : Infinity);
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx < b.left || cx > b.right || cy < b.top || cy > floor) return;
    const fx = document.createElement('div');
    fx.className = 'land-fx';
    fx.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;--mgr:${getComputedStyle(tile).getPropertyValue('--mgr')}`;
    let sparks = '';
    for (let i = 0; i < 16; i++) sparks += `<i style="--a:${i * 22.5 + (i % 2 ? 8 : 0)}deg;--d:${i % 2 ? 30 : 52}px"></i>`;
    fx.innerHTML = `<b class="lf-ring"></b><b class="lf-ring two"></b>${sparks}`;
    document.body.appendChild(fx);
    // Gone when the slower ring finishes (timed by the animation, not a clock).
    fx.querySelector('.lf-ring.two').addEventListener('animationend', () => fx.remove());
    setTimeout(() => fx.remove(), 8000);
  }
  // Centre the tile that is up, by moving this one scroller. Nothing else on the page moves.
  // On a phone the panel floats over the board, so only the strip above it counts as visible.
  function centreOnClock(box) {
    if (!box) return;
    const cur = $('.tb-tile.now', box);
    if (!cur) return;
    const here = box.getBoundingClientRect();
    const sheet = $('#dsheet')?.getBoundingClientRect();
    const tall = sheet && sheet.top > here.top && sheet.top < here.bottom ? sheet.top - here.top : box.clientHeight;
    box.scrollLeft = Math.max(0, cur.offsetLeft - (box.clientWidth - cur.offsetWidth) / 2);
    box.scrollTop = Math.max(0, cur.offsetTop - (tall - cur.offsetHeight) / 2);
  }
  function drawAll() { if (!$('#plist')) return; drawWho(); drawClock(); drawPlayers(); drawBoard(); refreshSheet(); loadWatch(); }

  // On a phone the three admin buttons took half the banner, so they live behind the gear.
  function adminMenu() {
    const m = $('#sheet');
    const running = state.status === 'drafting';
    const paused = state.status === 'setup' && state.picks.length > 0;
    const rows = [];
    if (running) rows.push(['pause', ROOM_ICON.pause, 'Pause the draft', 'Nobody can pick until you start it again']);
    else if (state.status === 'setup') rows.push(['start', ROOM_ICON.play, paused ? 'Resume the draft' : 'Start the draft', paused ? `${state.picks.length} picks are safe` : 'Opens it for everyone']);
    if (running) rows.push(['nudge', ROOM_ICON.nudge, `Nudge ${esc(mgrName(state, state.onClock.managerId))}`, 'Sends a notification to whoever is up']);
    if (state.picks.length) rows.push(['undo', ROOM_ICON.undo, 'Undo last pick', 'Takes the most recent pick off the board']);
    rows.push(['settings', ROOM_ICON.settings, 'Draft settings', 'Format, order, field and picks']);
    m.innerHTML = `<div class="grabber"></div><h4>Draft controls</h4>
      ${rows.map(([k, icon, title, note]) => `<button class="srow" data-act="${k}"><span class="ic">${icon}</span>
        <span class="srow-txt"><span>${title}</span><span class="tiny muted">${note}</span></span><span class="chev">&rsaquo;</span></button>`).join('')}
      <div class="sheet-foot"><button class="btn" data-act="cancel">Cancel</button></div>`;
    openBottomSheet(m);
    m.onclick = (e) => { if (clickedOutside(m, e)) m.close(); };
    $$('[data-act]', m).forEach((b) => (b.onclick = () => {
      const act = b.dataset.act;
      m.close();
      if (act === 'settings') return go(`#/admin/${state.id}`);
      if (act === 'pause') return guard(async () => {
        state = await api('POST', `/admin/draft/${state.id}/status`, { status: 'setup' });
        toast('Draft paused. Nobody can pick until you start it again.');
        drawAll();
      });
      if (act === 'start') return guard(async () => {
        state = await api('POST', `/admin/draft/${state.id}/status`, { status: 'drafting' });
        toast(paused ? 'Draft is running again.' : 'Draft started.');
        drawAll();
      });
      if (act === 'nudge') return guard(async () => {
        const r = await api('POST', `/admin/draft/${state.id}/nudge`);
        toast(r.sent ? `Nudged ${r.name}.` : `${r.name} has no device signed up for notifications.`);
      });
      if (act === 'undo') return guard(async () => {
        if (await confirmBox('Undo last pick?', 'This removes the most recent pick.', 'Undo')) {
          state = await api('POST', `/admin/draft/${state.id}/undo`);
          drawAll();
        }
      });
    }));
  }

  async function pick(key) {
    const g = state.field.find((x) => x.key === key);
    const c = state.onClock;
    const m = me(state);
    const asAdmin = isAdmin() && (!m || m.managerId !== c.managerId);
    const ok = await confirmBox(`Draft ${g.name}?`, `${asAdmin ? `Admin pick for <b>${esc(mgrName(state, c.managerId))}</b>. ` : ''}Round ${c.round}, pick ${c.pick}.`, 'Draft');
    if (!ok) return;
    await guard(async () => {
      state = await api('POST', `/draft/${state.id}/pick`, { managerId: m?.managerId || c.managerId, pin: m?.pin, golferKey: key });
      drawAll();
      const mine = state.picks.find((p) => p.key === key);
      if (!mine) return toast(`${g.name} drafted`);
      haptics.buzz('success');
      showTakeBack(mine, asAdmin);
    });
  }

  // The second step after Draft: a bar that says the golfer is yours, with a 5 second Undo
  // in case the thumb slipped. It goes once the time is up or the next pick lands. Your own
  // pick is taken back with your PIN; a pick the admin made for someone else uses the admin undo.
  const TAKE_BACK_SECS = 5;
  function showTakeBack(p, asAdmin) {
    document.querySelector('.pickbar')?.remove();
    const bar = document.createElement('div');
    bar.className = 'pickbar';
    bar.setAttribute('role', 'status');
    const who = asAdmin ? `${esc(mgrName(state, p.managerId))} drafts` : 'You drafted';
    bar.innerHTML = `<span class="pb-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
      <span class="pb-txt"><span class="pb-k">${who}</span><b>${esc(p.name)}</b><span class="pb-sub">Round ${p.round}, pick ${p.n}</span></span>
      <button class="pb-undo" type="button" data-haptic="warn">Undo<span class="pb-sec">${TAKE_BACK_SECS}</span></button>
      <span class="pb-time" style="animation-duration:${TAKE_BACK_SECS}s"></span>`;
    document.body.appendChild(bar);
    requestAnimationFrame(() => bar.classList.add('in'));
    const started = Date.now();
    const close = () => { clearInterval(tick); bar.classList.remove('in'); bar.classList.add('out'); setTimeout(() => bar.remove(), 260); };
    const tick = setInterval(() => {
      const left = TAKE_BACK_SECS - Math.floor((Date.now() - started) / 1000);
      // Gone once time is up, the board has moved on, or the room was left.
      if (left <= 0 || !document.body.contains(bar) || state.picks.at(-1)?.n !== p.n || !location.hash.includes('/room')) return close();
      bar.querySelector('.pb-sec').textContent = left;
    }, 250);
    bar.querySelector('.pb-undo').onclick = () => guard(async () => {
      bar.querySelector('.pb-undo').disabled = true;
      try {
        if (asAdmin) state = await api('POST', `/admin/draft/${state.id}/undo`);
        else { const m = me(state); state = await api('POST', `/draft/${state.id}/take-back`, { managerId: p.managerId, pin: m?.pin, n: p.n }); }
      } finally { close(); }
      drawAll();
      toast(asAdmin ? `${p.name} is back in the pool` : `${p.name} is back in the pool. You're still on the clock.`, 3200);
    });
  }

  drawAll();
  let lastSig = '';
  every(async () => {
    try {
      const here = me(state)?.managerId;
      const d = await api('GET', `/draft/${state.id}${here ? `?here=${encodeURIComponent(here)}` : ''}`);
      const sig = `${d.updatedAt}|${d.picks.length}|${d.status}|${(d.present || []).join(',')}`;
      if (sig !== lastSig) {
        // A nudge when the clock comes round to you (Android; an iPhone only buzzes on a tap).
        if (here && d.onClock?.managerId === here && state.onClock?.managerId !== here) haptics.buzz('warn');
        lastSig = sig; state = d; drawAll();
      }
    } catch {}
  }, 2500);
}

async function identify(draft) {
  const m = $('#modal');
  // Nobody is picked to start with: a tap on your own photo is the first step, so nobody signs
  // in as the first name on the list by tapping Continue too fast.
  m.innerHTML = `<h3>Who are you?</h3>
    <form method="dialog" class="stack">
      <input type="hidden" name="mid" value="" />
      <div class="who-grid" role="radiogroup" aria-label="Manager">${draft.managers.map((x) => `<button type="button" class="who-tile" role="radio" aria-checked="false" data-mid="${esc(x.id)}">${mgrFace(draft, x.id, 'lg')}<span>${esc(x.name)}</span></button>`).join('')}</div>
      <label class="field" id="pinField" hidden>PIN<input name="pin" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="4-digit PIN" /></label>
      <div class="notice bad" id="pinErr" hidden></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok" id="whoOk" disabled>Continue</button></div>
    </form>`;
  m.showModal();
  $$('.who-tile', m).forEach((b) => (b.onclick = () => {
    $$('.who-tile', m).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    const form = $('form', m);
    form.mid.value = b.dataset.mid;
    $('#pinField', m).hidden = false;
    $('#pinErr', m).hidden = true;
    $('#whoOk', m).disabled = false;
    form.pin.value = '';
    form.pin.focus();
  }));
  return new Promise((resolve) => {
    const form = $('form', m);
    form.onsubmit = async (e) => {
      if (e.submitter?.value !== 'ok') { m.close(); return resolve(false); }
      e.preventDefault();
      const managerId = form.mid.value;
      if (!managerId) return;
      const pin = form.pin.value.trim();
      const r = await api('POST', `/draft/${draft.id}/verify-pin`, { managerId, pin }).catch((e) => ({ ok: false, error: e.message }));
      if (!r.ok) {
        const err = $('#pinErr');
        err.textContent = r.locked
          ? 'Too many wrong PINs. You are locked out until the admin unlocks you.'
          : r.error || (r.left <= 3 ? `That PIN doesn't match. ${r.left} ${r.left === 1 ? 'try' : 'tries'} left before you're locked out.` : "That PIN doesn't match.");
        err.hidden = false;
        return;
      }
      rememberMe(draft.managers.find((x) => x.id === managerId).name, pin);
      store.del(`me:${draft.id}`);
      m.close();
      resolve(true);
    };
  });
}

// A manager changes their own PIN. It is theirs across every tournament, so saved logins in this
// browser for other tournaments get the new PIN too.
function changePin(draft, who) {
  const m = $('#modal');
  const mgr = draft.managers.find((x) => x.id === who.managerId);
  const hasPin = mgr?.hasPin;
  m.innerHTML = `<h3>Change your PIN</h3>
    <p class="tiny muted" style="margin:0 0 10px">Your PIN works for every tournament, not just this one.</p>
    <form method="dialog" class="stack">
      ${hasPin ? '<label class="field">Current PIN<input name="cur" inputmode="numeric" autocomplete="current-password" maxlength="8" required /></label>' : '<p class="tiny muted" style="margin:0">You don\'t have a PIN yet. Set one so nobody else can pick for you.</p>'}
      <label class="field">New PIN<input name="n1" inputmode="numeric" autocomplete="new-password" maxlength="4" pattern="\\d{4}" placeholder="4 digits" required /></label>
      <label class="field">New PIN again<input name="n2" inputmode="numeric" autocomplete="new-password" maxlength="4" pattern="\\d{4}" placeholder="4 digits" required /></label>
      <div class="notice bad" id="cpErr" hidden></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Save PIN</button></div>
    </form>`;
  m.showModal();
  const form = $('form', m);
  const showErr = (t) => { $('#cpErr').textContent = t; $('#cpErr').hidden = false; };
  form.onsubmit = async (e) => {
    if (e.submitter?.value !== 'ok') return m.close();
    e.preventDefault();
    const cur = hasPin ? form.cur.value.trim() : '';
    const n1 = form.n1.value.trim();
    if (!/^\d{4}$/.test(n1)) return showErr('Your new PIN must be exactly 4 digits.');
    if (n1 !== form.n2.value.trim()) return showErr("The two new PINs don't match.");
    try {
      await api('POST', `/draft/${draft.id}/change-pin`, { managerId: who.managerId, pin: cur, newPin: n1 });
    } catch (err) { return showErr(err.message); }
    // The saved login is per person, so one update covers every tournament on this device.
    rememberMe(who.name || mgrName(draft, who.managerId), n1);
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('me:')) localStorage.removeItem(k);
      }
    } catch {}
    m.close();
    toast('PIN changed. Use it for every tournament.');
  };
}

// A manager renames themselves. It is the same person, so every tournament, past winner, photo
// and the PIN come along. The server wants their PIN, and wants one set at all.
function changeName(draft, who, mgr) {
  const m = $('#modal');
  if (mgr?.hasPin === false) {
    m.innerHTML = `<h3>Set a PIN first</h3><p class="small muted">So nobody else can change your name, you need a PIN before you can change it. It is under Security on this page.</p>
      <form method="dialog" class="row" style="justify-content:flex-end"><button class="btn primary" value="ok">OK</button></form>`;
    m.showModal();
    return;
  }
  m.innerHTML = `<h3>Change your name</h3>
    <p class="tiny muted" style="margin:0 0 10px">It changes everywhere: the draft board, the standings and every past tournament and win. Your PIN and photo stay the same.</p>
    <form method="dialog" class="stack">
      <label class="field">Name<input name="nm" maxlength="40" autocomplete="nickname" required value="${esc(who.name)}" /></label>
      <div class="notice bad" id="cnErr" hidden></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Save name</button></div>
    </form>`;
  m.showModal();
  const form = $('form', m);
  const showErr = (t) => { $('#cnErr').textContent = t; $('#cnErr').hidden = false; };
  form.onsubmit = async (e) => {
    if (e.submitter?.value !== 'ok') return m.close();
    e.preventDefault();
    const name = form.nm.value.trim().replace(/\s+/g, ' ');
    if (name === who.name) return m.close();
    let r;
    try { r = await api('POST', `/draft/${draft.id}/rename`, { managerId: who.managerId, pin: who.pin, name }); } catch (err) { return showErr(err.message); }
    // Who you are on this device is remembered by name, so that moves too.
    rememberMe(r.name, who.pin);
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('me:')) localStorage.removeItem(k);
      }
    } catch {}
    forget('/draft/');
    forget('/stats');
    forget('/history');
    m.close();
    toast(`You're ${r.name} now, everywhere.`);
    route();
  };
}

// ---------- leaderboard ----------
function roundCell(g, i) {
  const v = g.scoredRounds?.[i];
  if (!v) return '<td class="c hide-sm">-</td>';
  // A round the golfer never played counts as the penalty score; show a red dash instead of the number.
  if (g.penaltyRounds?.[i]) return `<td class="c hide-sm pen" title="Missed round: counts as ${v}">&ndash;</td>`;
  return `<td class="c hide-sm">${v}</td>`;
}
function golferRow(g, extraCls = '') {
  const thru = g.status !== 'active' ? '' : g.thru ? g.thru : g.teeTime ? fmtTee(g.teeTime).replace(/^\w+ /, '') : '-';
  const score = g.status === 'active' ? fmtPar(g.teamToPar) : `<span class="badge out">${esc(g.status.toUpperCase())}</span>`;
  const sub = g.subFor ? ` <span class="badge" title="Subbed in for ${esc(g.subFor)}">SUB</span>` : '';
  return `<tr class="${extraCls}">
    <td class="tiny muted hide-sm">${esc(g.pos || '')}</td>
    <td class="g"><button type="button" class="g-link" data-card="${esc(g.pickKey || g.key)}" data-name="${esc(g.name)}">${esc(g.name)}</button>${sub}${g.overridden ? ' <span class="tiny muted" title="Adjusted by admin">*</span>' : ''}</td>
    <td class="c ${parCls(g.teamToPar)}">${score}</td>
    <td class="c hide-sm ${parCls(Number(g.today))}">${esc(g.status === 'active' ? g.today || '-' : '-')}</td>
    <td class="c">${esc(thru)}</td>
    ${[0, 1, 2, 3].map((i) => roundCell(g, i)).join('')}
    <td class="num"><b>${g.strokes || '-'}</b></td></tr>`;
}

// ---------- live score animations ----------
// When a poll brings in new scores, the standings animate in place instead of just redrawing:
// the team's number rolls to its new value with a +1 / -1 badge above it, and a team that
// passes someone lifts out of the table and slides up into its new spot. Golf scores, so a
// lower number is better: a minus badge is good news (green), a plus badge is bad (red).
const calmMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Rolls a score cell from one to-par value to another, one stroke at a time, and pops the
// net change above it. A birdie rolls the new number up from below, a bogey drops it from above.
// Returns how long the roll takes, so a reorder can wait for it.
function bumpScore(cell, from, to) {
  const delta = to - from;
  if (!cell || !delta) return 0;
  const good = delta < 0;
  const wrap = document.createElement('span');
  wrap.className = 'bump';
  const roll = document.createElement('span');
  roll.className = 'roll';
  const face = (n) => { const f = document.createElement('span'); f.className = parCls(n); f.textContent = fmtPar(n); return f; };
  let cur = face(from);
  roll.append(cur);
  const badge = document.createElement('span');
  badge.className = `delta ${good ? 'good' : 'bad'}`;
  badge.textContent = delta > 0 ? `+${delta}` : String(delta);
  wrap.append(roll, badge);
  const keep = cell.className;
  cell.className = keep.replace(/\bunder\b/g, '');
  cell.replaceChildren(wrap);
  // Step through each stroke, but never more than four steps, so a big swing still lands quickly.
  const steps = Math.min(Math.abs(delta), 4);
  const each = Math.round(620 / steps);
  const dir = good ? 1 : -1;
  // Every face is laid out now and given a delay, rather than timers, so the whole thing runs
  // on the animation clock and stays in step with the badge.
  const opts = (i) => ({ duration: each * 0.92, delay: 200 + (i - 1) * each, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'both' });
  for (let i = 1; i <= steps; i++) {
    const n = i === steps ? to : from + Math.sign(delta) * i;
    const next = face(n);
    roll.append(next);
    const prev = cur;
    cur = next;
    prev.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(${-dir * 90}%)`, opacity: 0 }], opts(i));
    next.animate([{ transform: `translateY(${dir * 90}%)`, opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], opts(i));
  }
  badge.animate([
    { opacity: 0, transform: 'translateY(6px) scale(.4)' },
    { opacity: 1, transform: 'translateY(-2px) scale(1.2)', offset: 0.08 },
    { opacity: 1, transform: 'translateY(0) scale(1)', offset: 0.14 },
    { opacity: 1, transform: 'translateY(0) scale(1)', offset: 0.85 },
    { opacity: 0, transform: 'translateY(-8px) scale(.9)' },
  ], { duration: 3200, easing: 'ease-out', fill: 'both' }).onfinish = () => {
    // Back to the plain cell, exactly as the page drew it.
    if (!cell.isConnected) return;
    cell.className = keep;
    cell.textContent = fmtPar(to);
  };
  return 200 + steps * each;
}

// prev: what the last poll showed, by manager id, with each row's position in the table.
async function animateStandings(prev, teams) {
  if (calmMotion()) return;
  const rows = $$('#lb table.standings:not(.sb) tbody tr[data-m]');
  if (!rows.length) return;
  const byId = new Map(teams.map((t) => [t.managerId, t]));
  const moves = [];
  let rolled = 0;
  for (const row of rows) {
    const t = byId.get(row.dataset.m);
    const p = prev.get(row.dataset.m);
    if (!t || !p) continue;
    if (typeof p.toPar === 'number' && typeof t.toPar === 'number' && p.toPar !== t.toPar) {
      rolled = Math.max(rolled, bumpScore(row.querySelector('td.score'), p.toPar, t.toPar));
    }
    const dy = p.top - row.offsetTop;
    if (Math.abs(dy) > 1) moves.push({ row, t, p, dy, up: dy > 0 && t.rank < p.rank });
  }
  if (!moves.length) return;
  // Hold every row that is about to move where it used to be, still showing its old rank,
  // while the score change plays. Then they all slide to their new places together.
  const card = rows[0].closest('.card');
  card?.classList.add('reshuffle');
  for (const m of moves) {
    m.rankCell = m.row.querySelector('td.rank');
    m.rankCell.textContent = m.p.rank;
    m.row.classList.toggle('first', m.p.rank === 1);
    m.row.style.transform = `translateY(${m.dy}px)`;
  }
  // Waits on the animation clock too (an empty animation is a timer), for the same reason.
  if (rolled) await rows[0].animate([], { duration: rolled + 450 }).finished.catch(() => {});
  const lift = 280;
  const travel = 780;
  const settle = 320;
  const total = lift + travel + settle;
  const anims = moves.map((m) => {
    m.rankCell.textContent = m.t.rank;
    m.row.classList.toggle('first', m.t.rank === 1);
    m.row.style.transform = '';
    if (m.up) m.row.classList.add('climb');
    const from = `translateY(${m.dy}px)`;
    if (!m.up) {
      return m.row.animate([
        { transform: from },
        { transform: from, offset: lift / total },
        { transform: 'translateY(0)', offset: (lift + travel) / total, easing: 'ease-in-out' },
        { transform: 'translateY(0)' },
      ], { duration: total });
    }
    return m.row.animate([
      { transform: `${from} scale(1)` },
      { transform: `${from} scale(1.08)`, offset: lift / total, easing: 'cubic-bezier(.45,0,.2,1)' },
      { transform: 'translateY(0) scale(1.08)', offset: (lift + travel) / total, easing: 'ease-out' },
      { transform: 'translateY(0) scale(1)' },
    ], { duration: total, easing: 'ease-out' });
  });
  await Promise.all(anims.map((a) => a.finished.catch(() => {})));
  moves.forEach((m) => m.row.classList.remove('climb'));
  card?.classList.remove('reshuffle');
}

// The prize for a finishing place, from the tournament's payouts (1st, 2nd, 3rd in order).
const prizeFor = (draft, rank) => (draft.payouts || [])[rank - 1]?.prize || '';
const SHARE_ICON = '<svg class="ic-share" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M7.5 7.5 12 3l4.5 4.5"/><path d="M5 12v6.5A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V12"/></svg>';
const TROPHY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4.5a2.5 2.5 0 0 0 2.6 4M17 6h2.5a2.5 2.5 0 0 1-2.6 4"/></svg>';

// A finished tournament gets its winner up top: photo, margin, best golfer, prize.
function champBanner(draft, lb) {
  const winners = lb.teams.filter((t) => t.rank === 1);
  const w = winners[0];
  if (!w) return '';
  const next = lb.teams.find((t) => t.rank > 1);
  const margin = next ? next.toPar - w.toPar : 0;
  const star = [...w.lineup].filter((g) => g.counting && typeof g.toPar === 'number').sort((a, b) => a.toPar - b.toPar)[0];
  const prize = (draft.payouts || [])[0]?.prize;
  const names = winners.map((t) => `<a class="plain" href="#/m/${encodeURIComponent(personSlug(t.manager))}">${esc(t.manager)}</a>`).join(' and ');
  const by = winners.length > 1 ? 'Shared the win' : margin > 0 ? `Won by ${margin} ${margin === 1 ? 'stroke' : 'strokes'} over ${esc(next.manager)}` : `Won on the tiebreaker over ${esc(next?.manager || '')}`;
  return `<section class="card champ">
      <div class="champ-face">${mgrFace(draft, w.managerId, 'xl')}<span class="champ-cup">${TROPHY}</span></div>
      <div class="champ-txt">
        <span class="champ-k">${winners.length > 1 ? 'Champions' : 'Champion'}</span>
        <span class="champ-nm">${names}</span>
        <span class="small">${by} &middot; <b class="${parCls(w.toPar)}">${esc(w.toParDisplay)}</b></span>
        ${star ? `<span class="tiny muted">Carried by ${esc(star.name)}, ${esc(fmtPar(star.toPar))}${prize ? ` &middot; Takes home ${esc(prize)}` : ''}</span>` : ''}
      </div>
    </section>`;
}

// The standings as a picture, for the group text. Drawn here in the browser, in the colours of
// whichever theme you're using, then handed to the phone's share sheet.
async function resultImage(draft, lb) {
  const css = getComputedStyle(document.documentElement);
  const v = (k, d) => css.getPropertyValue(k).trim() || d;
  const C = { bg: v('--bg', '#f5f2e8'), card: v('--card', '#fff'), ink: v('--ink', '#17261d'), muted: v('--muted', '#5f6b62'), line: v('--line', '#ddd'), brand: v('--brand', '#0b5d2e'), brandInk: v('--brand-ink', '#fff'), accent: v('--accent', '#c9a227'), under: v('--under', '#b3261e'), good: v('--good', '#0f7a3d') };
  const head = v('--head-font', 'Georgia, serif');
  const body = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  await document.fonts?.ready;
  const teams = lb.teams;
  const W = 1080, ROW = 104, TOP = lb.final ? 470 : 300;
  const H = TOP + teams.length * ROW + 130;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d');
  const round = (X, Y, w, h, r) => { x.beginPath(); x.roundRect(X, Y, w, h, r); };
  x.fillStyle = C.bg; x.fillRect(0, 0, W, H);
  x.fillStyle = C.brand; x.fillRect(0, 0, W, 200);
  x.fillStyle = C.brandInk;
  x.font = `700 64px ${head}`; x.fillText(draft.name, 60, 108, W - 120);
  x.font = `500 32px ${body}`; x.globalAlpha = 0.85;
  const state = lb.final ? 'Final standings' : lb.event?.state === 'in' ? 'Live standings' : 'Standings';
  const when = new Date(lb.fetchedAt || Date.now());
  x.fillText(lb.final ? state : `${state} · ${when.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, 60, 160);
  x.globalAlpha = 1;
  const faces = await Promise.all(teams.map(async (t) => {
    const url = avatarUrl(draft.managers.find((m) => m.id === t.managerId)?.avatar);
    if (!url) return null;
    const img = new Image(); img.src = url;
    try { await img.decode(); return img; } catch { return null; }
  }));
  const drawFace = (i, cx, cy, r) => {
    const t = teams[i];
    const [bg, fg] = mgrColor(draft, t.managerId);
    x.save(); x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.closePath(); x.fillStyle = bg; x.fill(); x.clip();
    const img = faces[i];
    if (img) { const s = Math.max((2 * r) / img.naturalWidth, (2 * r) / img.naturalHeight); x.drawImage(img, cx - (img.naturalWidth * s) / 2, cy - (img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s); }
    else { x.fillStyle = fg; x.font = `700 ${Math.round(r * 0.8)}px ${body}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(initials(t.manager), cx, cy + 2); x.textAlign = 'left'; x.textBaseline = 'alphabetic'; }
    x.restore();
  };
  if (lb.final) {
    const w = teams[0];
    round(60, 240, W - 120, 190, 28); x.fillStyle = C.card; x.fill(); x.strokeStyle = C.accent; x.lineWidth = 4; x.stroke();
    drawFace(0, 165, 335, 66);
    x.fillStyle = C.accent; x.font = `700 26px ${body}`; x.fillText('CHAMPION', 260, 300);
    x.fillStyle = C.ink; x.font = `700 62px ${head}`; x.fillText(teams.filter((t) => t.rank === 1).map((t) => t.manager).join(' & '), 260, 366, 560);
    x.textAlign = 'right'; x.fillStyle = w.toPar < 0 ? C.under : C.ink; x.font = `700 70px ${head}`; x.fillText(w.toParDisplay, W - 100, 368); x.textAlign = 'left';
  }
  round(60, TOP, W - 120, teams.length * ROW, 28); x.fillStyle = C.card; x.fill();
  teams.forEach((t, i) => {
    const y = TOP + i * ROW;
    if (i) { x.fillStyle = C.line; x.fillRect(90, y, W - 180, 2); }
    const mid = y + ROW / 2;
    x.fillStyle = C.muted; x.font = `700 40px ${head}`; x.fillText(String(t.rank), 100, mid + 14);
    drawFace(i, 205, mid, 32);
    x.fillStyle = C.ink; x.font = `600 40px ${body}`; x.fillText(t.manager, 262, mid + 14, 480);
    x.textAlign = 'right';
    x.fillStyle = t.toPar < 0 ? C.under : C.ink; x.font = `700 44px ${head}`; x.fillText(t.toParDisplay, W - 100, mid + 15);
    x.textAlign = 'left';
  });
  x.fillStyle = C.muted; x.font = `500 28px ${body}`; x.textAlign = 'center';
  x.fillText(location.host, W / 2, H - 52); x.textAlign = 'left';
  return new Promise((res) => cv.toBlob(res, 'image/png'));
}
async function shareResult(draft, lb) {
  const blob = await resultImage(draft, lb);
  const file = new File([blob], `${draft.name.replace(/[^\w]+/g, '-')}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: draft.name }); } catch (e) { if (e.name !== 'AbortError') throw e; }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Picture saved.');
}

function renderLeaderboard(draft) {
  app.innerHTML = `<div class="hero"><div><h1>${esc(draft.name)}</h1><div class="meta" id="lbMeta"></div></div>
    <div class="row"><button class="btn sm" id="shareLb" hidden>${SHARE_ICON}Share</button>${isAdmin() && draft.status !== 'final' ? '<button class="btn sm" id="refresh">Refresh</button>' : ''}</div></div>
    <div id="lbErr"></div><div id="lb">${skeleton(7)}</div>`;
  let shown = null;   // the standings the last live poll drew, so the next one can animate the change
  const draw = async (force, pre) => {
    if (!$('#lb')) return;
    const [lb, cut] = pre || await Promise.all([
      api('GET', `/draft/${draft.id}/scores${force ? '?refresh=1' : ''}`),
      draft.settings?.hasCut === false ? null : api('GET', `/draft/${draft.id}/cut`).catch(() => null),
    ]);
    if (!$('#lb')) return;   // left the page while the scores were loading
    const state = lb.event?.state;
    const stateTxt = lb.final ? 'Final' : state === 'in' ? 'Live' : state === 'post' ? 'Round complete' : draft.picks.length ? 'Starts soon' : 'Not started';
    $('#lbMeta').innerHTML = `<span class="pill ${state === 'in' && !lb.final ? 'live' : ''}">${stateTxt}</span>
      ${lb.event?.par ? `<span class="pill">Par ${lb.event.par}</span>` : ''}
      <span class="pill">Best ${lb.settings.counting} of ${lb.settings.starters} count</span>
      ${lb.fetchedAt ? `<span class="tiny muted">Updated ${new Date(lb.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>` : ''}`;
    const stale = lb.offline || offlineSince;
    $('#lbErr').innerHTML = (lb.error ? `<div class="notice bad" style="margin-bottom:12px">${esc(lb.error)}</div>` : '')
      + (stale ? `<div class="offline">No connection. Showing the scores from <b>${esc(fmtAgo(lb.cachedAt || offlineSince))}</b>.</div>` : '');
    if (!draft.picks.length) { $('#lb').outerHTML = '<div id="lb" class="card pad muted">No picks yet. Scores show up here after the draft.</div>'; return; }
    const started = lb.final || (state && state !== 'pre');
    const mine = me(draft)?.managerId || null;
    // Win chance columns appear once there's enough golf to simulate, and drop off when it's over.
    const wp = !lb.final && lb.winProb?.available ? lb.winProb : null;
    const bestWin = wp ? Math.max(...Object.values(wp.teams).map((x) => x.win)) : 0;
    const wpCells = (t) => {
      if (!wp) return '';
      const x = wp.teams[t.managerId] || { win: 0, money: 0 };
      return `<td class="num"><div class="wp ${x.win === bestWin && x.win > 0 ? 'fav' : ''}"><b>${pctTxt(x.win)}</b>${bar(x.win)}</div></td><td class="num hide-sm muted">${pctTxt(x.money)}</td>`;
    };
    const standings = `<div class="card"><div class="table-wrap"><table class="standings ${wp ? 'has-wp' : ''}">
      <thead><tr><th>Pos</th><th>Manager</th><th class="num">To par</th>${wp ? `<th class="num"><span class="lbl-lg">Win chance</span><span class="lbl-sm">Win</span></th><th class="num hide-sm">Top ${wp.paid}</th>` : ''}<th class="num ${wp ? 'hide-sm' : ''}">Strokes</th><th class="num hide-sm">Pick</th></tr></thead><tbody>
      ${lb.teams.map((t) => `<tr data-m="${esc(t.managerId)}" class="${t.rank === 1 ? 'first' : ''} ${t.managerId === mine ? 'mine' : ''}"><td class="rank">${t.rank}</td><td class="mgr">${mgrFace(draft, t.managerId, 'xs')}<a href="#" class="jump" data-team="${esc(t.managerId)}">${esc(t.manager)}</a>${lb.final && prizeFor(draft, t.rank) ? ` <span class="prize">${esc(prizeFor(draft, t.rank))}</span>` : ''}${t.tiedOnScore && started ? ` <button type="button" class="tb-chip" data-tb="${esc(t.managerId)}">Tiebreaker</button>` : ''}</td>
        <td class="num score ${parCls(t.toPar)}">${esc(t.toParDisplay)}</td>${wpCells(t)}<td class="num strokes ${wp ? 'hide-sm' : ''}">${t.strokes || '-'}</td><td class="num hide-sm muted">${t.draftPos}</td></tr>`).join('')}
      </tbody></table></div>
</div>
`;
    // Only while the cut is still in play. Once it is decided this drops off and the Cut tab has the result.
    const cutStrip = cut?.available && !cut.final && cut.lines?.length
      ? `<section class="card cutstrip">
          <h2>Projected Cutline</h2>
          <div class="cutlines compact">${cutlineCards(cut.lines)}</div>
          <a href="#/d/${draft.id}/cut" class="tiny">Full projection</a></section>`
      : '';
    // Side bet lives here now rather than in a tab of its own.
    const sb = (lb.sideBet || []).filter((x) => x.golfers.length);
    const sbLead = sb[0];
    const sbOpen = store.get('sbOpen', false);
    const sideBet = sb.length ? `<details class="card disclose" id="sbCard" ${sbOpen ? 'open' : ''}>
      <summary><span class="d-title">Side bet</span>
        ${sbLead ? `<span class="d-sum">${mgrFace(draft, sbLead.managerId, 'xs')}${esc(sbLead.manager)} <b class="${parCls(sbLead.golfers[0]?.teamToPar)}">${esc(fmtPar(sbLead.golfers[0]?.teamToPar))}</b></span>` : ''}
        <svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>
      </summary>
      ${lb.final && lb.sideBetWinner ? `<p class="d-note"><b>Winner: ${esc(lb.sideBetWinner)}</b></p>` : lb.sideBetTie ? '<p class="d-note">Tied at the top. The admin picks the winner at finalize.</p>' : ''}
      <div class="table-wrap"><table class="standings sb"><thead><tr><th>Pos</th><th>Manager</th><th>Best backup</th><th class="num">Score</th><th class="hide-sm">Next backup</th></tr></thead><tbody>
      ${sb.map((x) => `<tr class="${x.rank === 1 ? 'first' : ''} ${x.managerId === mine ? 'mine' : ''}">
        <td class="rank">${x.rank}</td><td class="mgr">${mgrFace(draft, x.managerId, 'xs')}${esc(x.manager)}</td>
        <td class="g">${esc(x.golfers[0]?.name || '')}${x.golfers[0] && x.golfers[0].status !== 'active' ? ` <span class="badge out">${esc(x.golfers[0].status.toUpperCase())}</span>` : ''}</td>
        <td class="num score ${parCls(x.golfers[0]?.teamToPar)}">${esc(fmtPar(x.golfers[0]?.teamToPar))}</td>
        <td class="hide-sm muted">${x.golfers[1] ? `${esc(x.golfers[1].name)}, ${esc(fmtPar(x.golfers[1].teamToPar))}` : ''}</td></tr>`).join('')}
      </tbody></table></div></details>` : '';

    // Your own team first, then everyone else in rank order.
    const ordered = mine ? [...lb.teams].sort((a, b) => (b.managerId === mine) - (a.managerId === mine)) : lb.teams;
    const cards = ordered.map((t) => `<article class="card team ${t.managerId === mine ? 'mine' : ''}" id="team-${esc(t.managerId)}">
      <div class="team-head"><div class="row" style="gap:10px"><span class="rk">${t.rank}</span><div><h3 style="margin:0" class="team-nm">${mgrFace(draft, t.managerId, 'sm')}${esc(t.manager)}</h3><div class="tiny muted">${t.strokes ? `${t.strokes} strokes · ` : ''}${t.strokesComplete ? 'Final' : `${t.lineup.filter((g) => g.status === 'active').length} of ${t.lineup.length} still playing`}${t.replaced.length ? ` · ${t.replaced.map((r) => `${esc(r.name)} WD before start`).join(', ')}` : ''}</div></div></div>
      <div class="tot ${parCls(t.toPar)}">${esc(t.toParDisplay)}</div></div>
      <div class="table-wrap"><table><thead><tr><th class="hide-sm">Pos</th><th>Golfer</th><th class="c">Score</th><th class="c hide-sm">Today</th><th class="c">Thru</th><th class="c hide-sm">R1</th><th class="c hide-sm">R2</th><th class="c hide-sm">R3</th><th class="c hide-sm">R4</th><th class="num">Tot</th></tr></thead>
      <tbody>${t.lineup.map((g) => golferRow(g, g.counting ? '' : 'dim')).join('')}
      ${t.bench.filter((b) => !b.usedAsSub).map((g) => golferRow({ ...g, pos: `R${g.round}` }, 'bench-row')).join('')}</tbody></table></div>
    </article>`).join('');
    // The key explains the team cards, so it goes last. It sits inside the same grid as the
    // cards, which on a wide screen tucks it into the gap beside the final card instead of
    // leaving a full width bar stranded underneath.
    const legend = `<div class="legend tiny">
      <span><i class="sw sw-dim"></i>Faded row: doesn't count toward the team score</span>
      <span><i class="sw sw-bench"></i>Gray row: unused backup</span>
      <span><i class="sw sw-pen">&ndash;</i>Missed round: counts as ${lb.settings.penalty} shots</span>
    </div>`;
    // Phones hide the round by round columns for room. This says so, once, and only while the
    // phone is upright: rotating makes it disappear, which is the proof it worked.
    const tip = store.get('rotTip') === 'done' ? '' : `<div class="rotate-hint" id="rotTip">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <g class="ph"><rect x="9.1" y="6.2" width="5.8" height="11.6" rx="1.4"/><path d="M11.3 8h1.4"/><path d="M11.4 16.1h1.2"/></g>
        <path d="M9.9 3.1a9.4 9.4 0 0 1 10.8 5.6"/><path d="M12.6 1.4 9.3 3.2l2.2 3"/>
        <path d="M14.1 20.9a9.4 9.4 0 0 1-10.8-5.6"/><path d="M11.4 22.6l3.3-1.8-2.2-3"/></svg>
      <span>Rotate your phone for round scores</span>
      <button type="button" aria-label="Got it">&times;</button></div>`;
    // Where each team sat before this redraw, so the change can animate in place. Only between
    // two live polls: a cached copy from an earlier visit could be hours old.
    const prev = shown && !pre && !lb.final ? new Map(lb.teams.map((t) => {
      const p = shown.get(t.managerId);
      const row = document.querySelector(`#lb table.standings:not(.sb) tr[data-m="${CSS.escape(t.managerId)}"]`);
      return [t.managerId, p && row ? { ...p, top: row.offsetTop } : null];
    })) : null;
    if (!pre) shown = new Map(lb.teams.map((t) => [t.managerId, { toPar: t.toPar, rank: t.rank }]));
    $('#lb').outerHTML = `<div id="lb" class="stack">${lb.final ? champBanner(draft, lb) : ''}${standings}${cutStrip}${sideBet}${tip}<div class="teams">${cards}${legend}</div></div>`;
    const share = () => guard(() => shareResult(draft, lb));
    if ($('#shareLb') && started) { $('#shareLb').hidden = false; $('#shareLb').onclick = share; }
    if ($('#rotTip')) {
      const done = () => { store.set('rotTip', 'done'); $('#rotTip')?.remove(); };
      $('#rotTip button').onclick = done;
      // Turning the phone counts as having learned it, so it never comes back.
      const land = window.matchMedia('(orientation: landscape)');
      if (land.matches) done();
      else land.addEventListener('change', (e) => e.matches && done(), { once: true });
    }
    if (prev) animateStandings(prev, lb.teams).catch(() => {});
    if ($('#sbCard')) $('#sbCard').ontoggle = () => store.set('sbOpen', $('#sbCard').open);
    $$('#lb .tb-chip').forEach((b) => (b.onclick = () => showTiebreak(lb, b.dataset.tb)));
    $$('#lb .g-link').forEach((b) => (b.onclick = () => {
      const g = lb.teams.flatMap((t) => [...t.lineup, ...t.bench]).find((x) => (x.pickKey || x.key) === b.dataset.card);
      showScorecard(draft, b.dataset.card, b.dataset.name, g);
    }));
    $$('#lb .jump').forEach((a) => (a.onclick = (e) => {
      e.preventDefault();
      const card = document.getElementById(`team-${a.dataset.team}`);
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      card.classList.remove('flash');
      void card.offsetWidth;
      card.classList.add('flash');
    }));
  };
  const warm = peek(`/draft/${draft.id}/scores`);
  if (warm) draw(false, [warm, peek(`/draft/${draft.id}/cut`)]).catch(() => {});
  guard(() => draw());
  if ($('#refresh')) $('#refresh').onclick = () => guard(async () => { await draw(true); toast('Scores refreshed'); });
  if (draft.status !== 'final') every(() => draw().catch(() => {}), 60_000);
}

// One dialog for a golfer, with two sides to it. Scorecard is hole by hole for this week and
// only exists once they have teed off, so before a tournament the dialog is Form on its own and
// there is no empty tab to tap. Form is their last dozen tournaments, which is the thing worth
// reading while you are deciding who to draft.
async function showGolfer(draft, key, name, g) {
  const m = $('#modal');
  m.classList.add('wide');
  m.onclose = () => m.classList.remove('wide');
  m.onclick = (e) => { if (clickedOutside(m, e)) m.close(); };
  let tab = 'card';
  let card = null;
  let form = null;

  const head = () => `<div class="sc-head"><div><h3 style="margin:0">${esc(name)}</h3>
    <div class="tiny muted">${g ? [g.pos && `Pos ${esc(g.pos)}`, g.status !== 'active' ? esc(g.status.toUpperCase()) : `${esc(fmtPar(g.teamToPar))} total`, g.thru && g.status === 'active' ? `Thru ${esc(g.thru)}` : ''].filter(Boolean).join(' &middot; ') : ''}</div>${g?.subFor ? `<div class="tiny" style="margin-top:4px"><span class="badge">SUB</span> Subbed in for ${esc(g.subFor)}</div>` : ''}</div>
    <button class="btn sm" value="close" id="scClose">Close</button></div>`;
  const shut = () => { const b = $('#scClose'); if (b) b.onclick = () => m.close(); };

  m.innerHTML = `${head()}${skeleton(4)}`;
  if (!m.open) m.showModal();
  shut();

  const [c, f] = await Promise.all([
    api('GET', `/draft/${draft.id}/scorecard?key=${encodeURIComponent(key)}`).catch((e) => ({ available: false, reason: e.message })),
    api('GET', `/draft/${draft.id}/form?key=${encodeURIComponent(key)}`).catch((e) => ({ available: false, reason: e.message })),
  ]);
  if (!m.open) return;
  card = c;
  form = f;
  // Open on the scorecard when there is one to look at, otherwise on form. Same rule everywhere,
  // so it does not matter which page you tapped the name on.
  tab = card.available ? 'card' : 'form';

  // ---------- scorecard ----------
  const cardTab = () => {
    if (!card.available) return `<p class="muted" style="margin:18px 0 6px">${esc(card.reason || 'No scorecard available.')}</p>`;
    const rounds = card.rounds;
    const played = rounds.map((r) => (r ? r.filter(Boolean) : []));
    if (cardSel === null) cardSel = [3, 2, 1, 0].find((i) => played[i].length) ?? 0;
    const sel = cardSel;
    const cls = (rel) => (rel === null || rel === undefined ? '' : rel <= -2 ? 'eagle' : rel === -1 ? 'birdie' : rel === 1 ? 'bogey' : rel >= 2 ? 'dbl' : '');
    const half = (c2, from, label) => {
      const idx = Array.from({ length: 9 }, (_, i) => from + i);
      const pars = idx.map((i) => card.pars?.[i]);
      const parSum = pars.every((x) => x) ? pars.reduce((a, b) => a + b, 0) : '';
      const scores = idx.map((i) => c2?.[i]);
      const sum = scores.some(Boolean) ? scores.reduce((a, h) => a + (h ? h[0] : 0), 0) : '';
      return `<table class="sc"><thead><tr><th>Hole</th>${idx.map((i) => `<th>${i + 1}</th>`).join('')}<th>${label}</th></tr></thead><tbody>
        <tr class="par"><td>Par</td>${pars.map((x) => `<td>${x ?? ''}</td>`).join('')}<td>${parSum}</td></tr>
        <tr><td>Score</td>${scores.map((h) => `<td>${h ? `<span class="sc-cell ${cls(h[1])}">${h[0]}</span>` : ''}</td>`).join('')}<td><b>${sum}</b></td></tr></tbody></table>`;
    };
    const strokes = played[sel].reduce((a, h) => a + h[0], 0);
    const rel = played[sel].every((h) => h[1] !== null) ? played[sel].reduce((a, h) => a + h[1], 0) : null;
    const rtabs = [0, 1, 2, 3].map((i) => `<button type="button" class="sc-tab ${i === sel ? 'on' : ''}" data-r="${i}" ${played[i].length ? '' : 'disabled'}><span class="long">Round&nbsp;</span><span class="short">R</span>${i + 1}</button>`).join('');
    const penalty = g && g.status !== 'active' && g.penaltyRounds?.[sel] ? `<p class="small pen" style="margin:6px 0 0">Counts as ${g.scoredRounds[sel]} for your team (missed round).</p>` : '';
    return `<div class="sc-tabs">${rtabs}</div>
      ${rounds[sel] && played[sel].length ? `<div class="sc-sum small">${played[sel].length < 18 ? `Thru ${played[sel].length}:` : 'Final:'} ${rel !== null ? `<b>(${esc(fmtPar(rel))})</b> ` : ''}${strokes} total shots</div>
      <div class="sc-wrap">${half(rounds[sel], 0, 'Out')}${half(rounds[sel], 9, 'In')}</div>` : `<p class="muted">No holes played in round ${sel + 1}.</p>`}
      ${penalty}
      <div class="sc-legend tiny"><span><i class="sc-cell eagle"></i>Eagle or better</span><span><i class="sc-cell birdie"></i>Birdie</span><span><i class="sc-cell bogey"></i>Bogey</span><span><i class="sc-cell dbl"></i>Double bogey or worse</span></div>`;
  };

  // ---------- form ----------
  const formTab = () => {
    if (!form.available) return `<p class="muted" style="margin:18px 0 6px">${esc(form.reason || 'No recent results available.')}</p>`;
    const bio = form.bio || {};
    const bits = [bio.age && `${bio.age}`, bio.turnedPro && `turned pro ${bio.turnedPro}`, bio.college, bio.birthPlace].filter(Boolean);
    const season = (form.season || []).map((st) => `<div class="fstat"><span>${esc(st.label)}</span><b>${esc(st.value)}</b>${st.rank ? `<i>${esc(st.rank)} on tour</i>` : ''}</div>`).join('');
    const splits = (form.splits || []).filter((sp) => sp.events).map((sp) => `<div class="fsplit"><b>${esc(sp.label)}</b><span>${esc(sp.events)} events${sp.cutsMade ? `, ${esc(sp.cutsMade)} cuts made` : ''}${sp.topTen ? `, ${esc(sp.topTen)} top tens` : ''}${sp.earnings ? ` &middot; ${esc(sp.earnings)}` : ''}</span></div>`).join('');
    const when = (iso) => (iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');
    const rows = (form.recent || []).map((r) => `<tr>
      <td class="f-ev"><span>${esc(r.name)}</span><i>${esc(when(r.date))}</i></td>
      <td class="c"><b>${esc(r.position || '-')}</b></td>
      <td class="c ${parCls(toPar(r.score))}">${esc(r.score ?? '')}</td>
      <td class="num hide-sm">${esc(r.earnings || '')}</td></tr>`).join('');
    return `${bits.length ? `<p class="tiny muted" style="margin:0 0 10px">${bits.map((b) => esc(b)).join(' &middot; ')}</p>` : ''}
      ${season ? `<div class="fstats">${season}</div>` : ''}
      ${splits ? `<div class="fsplits">${splits}</div>` : ''}
      ${rows ? `<div class="table-wrap"><table class="form-table"><thead><tr><th>Tournament</th><th class="c">Fin</th><th class="c">Score</th><th class="num hide-sm">Earned</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : '<p class="muted">No completed tournaments on record.</p>'}
      <p class="tiny muted" style="margin:10px 0 0">From ESPN${form.updatedAt ? `, updated ${ago(new Date(form.updatedAt).toISOString())}` : ''}.</p>`;
  };

  let cardSel = null;
  const draw = () => {
    // Only offer the two-way switch when both sides have something in them.
    const both = card.available && form.available;
    const seg = both ? `<div class="seg g-seg" id="gSeg">
        <button type="button" class="btn ${tab === 'card' ? 'on' : ''}" data-tab="card">Scorecard</button>
        <button type="button" class="btn ${tab === 'form' ? 'on' : ''}" data-tab="form">Form</button>
      </div>` : '';
    m.innerHTML = `${head()}${seg}<div class="g-body">${tab === 'card' ? cardTab() : formTab()}</div>`;
    shut();
    $$('[data-tab]', m).forEach((b) => (b.onclick = () => { tab = b.dataset.tab; draw(); }));
    $$('.sc-tab', m).forEach((b) => (b.onclick = () => { cardSel = Number(b.dataset.r); draw(); }));
  };
  draw();
}

// The old name, still used in a few places.
const showScorecard = showGolfer;

function showTiebreak(lb, managerId) {
  const me = lb.teams.find((t) => t.managerId === managerId);
  if (!me) return;
  const group = lb.teams.filter((t) => t.toPar === me.toPar);
  const labels = ['Best 2', 'Best 4', 'Best 6', 'All 8'];
  // First column where the tied teams differ decides it
  const decider = labels.findIndex((_, i) => new Set(group.map((t) => t.tiebreak[i])).size > 1);
  const best = decider >= 0 ? Math.min(...group.map((t) => t.tiebreak[decider])) : null;
  const m = $('#modal');
  m.innerHTML = `<h3>Tiebreaker at ${esc(fmtPar(me.toPar))}</h3>
    <p class="small muted">Tied teams are compared by their best 2 golfers first, then best 4, 6, and all 8. The first column that's different decides it.</p>
    <div class="table-wrap"><table class="tb-table"><thead><tr><th>Manager</th>${labels.map((l, i) => `<th class="c ${i === decider ? 'decider' : ''}">${l}</th>`).join('')}</tr></thead>
    <tbody>${group.map((t) => `<tr class="${t.managerId === managerId ? 'hi' : ''}"><td><b>${esc(t.manager)}</b> <span class="tiny muted">${ordinal(t.rank)}</span></td>${t.tiebreak.map((v, i) => `<td class="c ${i === decider ? 'decider' : ''} ${i === decider && v === best ? 'win' : ''}">${esc(fmtPar(v))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="small" style="margin-top:12px">${decider >= 0 ? `Decided by the <b>${labels[decider].toLowerCase()}</b> golfers.` : 'Still tied on every tiebreaker. Per the rules, tied teams split the payout.'}${lb.final ? '' : ' <span class="muted">This can change as scores come in.</span>'}</p>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn primary" value="close">Close</button></div>`;
  m.showModal();
  $('button', m).onclick = () => m.close();
  m.onclick = (e) => { if (clickedOutside(m, e)) m.close(); };
}
// ---------- More sheet ----------
const GEAR_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" aria-hidden="true"><path d="M13.6 2.2a.9.9 0 0 1 .88.72l.35 1.72c.45.17.88.4 1.27.67l1.66-.56a.9.9 0 0 1 1.07.42l1.6 2.77a.9.9 0 0 1-.19 1.13l-1.32 1.14a7.4 7.4 0 0 1 0 1.58l1.32 1.14a.9.9 0 0 1 .19 1.13l-1.6 2.77a.9.9 0 0 1-1.07.42l-1.66-.56c-.4.27-.82.5-1.27.67l-.35 1.72a.9.9 0 0 1-.88.72h-3.2a.9.9 0 0 1-.88-.72l-.35-1.72a7.3 7.3 0 0 1-1.27-.67l-1.66.56a.9.9 0 0 1-1.07-.42l-1.6-2.77a.9.9 0 0 1 .19-1.13l1.32-1.14a7.4 7.4 0 0 1 0-1.58L5.06 9.07a.9.9 0 0 1-.19-1.13l1.6-2.77a.9.9 0 0 1 1.07-.42l1.66.56c.4-.27.82-.5 1.27-.67l.35-1.72a.9.9 0 0 1 .88-.72zM12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2z"/></svg>';

const ROOM_ICON = {
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9.5 5v14M14.5 5v14"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M7 4.8l12 7.2-12 7.2z"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h11a5 5 0 0 1 0 10H9"/><path d="M7.5 5.5L4 9l3.5 3.5"/></svg>',
  nudge: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 9a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6z"/><path d="M10.5 19.5a2 2 0 0 0 3 0"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="1.6" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="8" cy="17" r="1.6" fill="currentColor" stroke="none"/></svg>',
};

const SHEET_ICON = {
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5.5" width="16" height="15" rx="2.2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/><path d="M8 14h2M14 14h2M8 17.5h2"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/><circle cx="12" cy="15.5" r="1.2" fill="currentColor"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>',
  haptic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="3.5" width="8" height="17" rx="2"/><path d="M4.5 8.5v7M19.5 8.5v7M2 10.5v3M22 10.5v3"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11l8-6.5 8 6.5"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/></svg>',
  rules: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 3.5h9l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z"/><path d="M14 3.5V8h4.5M8.5 12.5h7M8.5 16h5"/></svg>',
  winners: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 4h8v5a4 4 0 0 1-8 0V4z"/><path d="M8 5.5H5.5A2.5 2.5 0 0 0 8 10M16 5.5h2.5A2.5 2.5 0 0 1 16 10"/><path d="M12 13v3M9 20h6M10.5 16h3l.5 4h-4z"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 3.5v2M12 18.5v2M4.9 7.8l1.7 1M17.4 15.2l1.7 1M4.9 16.2l1.7-1M17.4 8.8l1.7-1"/></svg>',
  theme: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="7.5"/><path d="M12 4.5a7.5 7.5 0 0 0 0 15z" fill="currentColor" stroke="none"/></svg>',
  login: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>',
  account: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/><path d="M17.5 3.5v3M16 5h3"/></svg>',
  stats: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20h16"/><path d="M7 20v-7M12 20V5M17 20v-10"/></svg>',
};

// A click on the backdrop reports the dialog itself as the target, but so does a click on the
// dialog's own padding, so the coordinates decide. Keyboard-activated clicks report 0,0 and are
// never a backdrop click.
const clickedOutside = (dialog, e) => {
  if (e.target !== dialog) return false;
  if (!e.clientX && !e.clientY) return false;
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
};

// Swipe the sheet down to close it, the way an iOS sheet behaves. A drag only starts when the
// sheet is scrolled to the top, so flicking through a long list still scrolls normally.
// A modal dialog still lets an iPhone scroll the page underneath it, which is where the swipe
// was going: the finger moved the standings behind the menu and the menu never budged. Pin the
// page while a sheet is open and put it back exactly where it was afterwards.
function lockPage(on) {
  const b = document.body;
  if (on) {
    if (b.dataset.locked !== undefined) return;
    b.dataset.locked = String(window.scrollY || 0);
    b.style.position = 'fixed';
    b.style.top = `-${window.scrollY || 0}px`;
    b.style.left = '0';
    b.style.right = '0';
    b.style.width = '100%';
  } else {
    if (b.dataset.locked === undefined) return;
    const y = Number(b.dataset.locked) || 0;
    delete b.dataset.locked;
    b.style.position = '';
    b.style.top = '';
    b.style.left = '';
    b.style.right = '';
    b.style.width = '';
    window.scrollTo(0, y);
  }
}

// Open a bottom sheet. A sheet short enough not to scroll hands every vertical gesture to the
// swipe instead of to the browser, so the drag works wherever you start it.
function openBottomSheet(sheet) {
  makeSwipeToClose(sheet);
  sheet.showModal();
  lockPage(true);
  sheet.style.touchAction = sheet.scrollHeight > sheet.clientHeight + 1 ? 'pan-y' : 'none';
}

function makeSwipeToClose(sheet) {
  if (sheet.dataset.swipe) return;
  sheet.dataset.swipe = '1';
  const CLOSE_AT = 90;        // px dragged before it dismisses
  const FLICK = 0.5;          // px per ms, a quick flick closes from a shorter drag
  let startY = 0, startT = 0, dy = 0, dragging = false, captured = false, id = null;

  const reset = (animate) => {
    sheet.style.transition = animate ? 'transform .22s cubic-bezier(.2,.7,.3,1)' : '';
    sheet.style.transform = '';
    sheet.style.touchAction = '';
  };

  sheet.addEventListener('pointerdown', (e) => {
    if (e.button) return;                                   // right click
    if (sheet.scrollTop > 0) return;                        // let the list scroll first
    if (e.target.closest('input, select, textarea')) return;
    startY = e.clientY; startT = performance.now(); dy = 0; dragging = true; captured = false; id = e.pointerId;
    sheet.style.transition = 'none';
    // Starting on the bar means you meant to drag, so claim the gesture straight away. Waiting
    // for the finger to move first let the browser's own scroll take it and the sheet stayed put.
    if (e.target.closest('.grabber')) {
      sheet.style.touchAction = 'none';
      try { sheet.setPointerCapture(id); captured = true; } catch {}
      if (e.cancelable) e.preventDefault();
    }
  });

  sheet.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== id) return;
    dy = e.clientY - startY;
    if (dy <= 0) { sheet.style.transform = ''; return; }
    if (dy > 6) {
      sheet.style.touchAction = 'none';                     // we own the gesture now
      // Capture now, so a drag that runs off the bottom of the screen still ends here.
      if (!captured) { try { sheet.setPointerCapture(id); captured = true; } catch {} }
      if (e.cancelable) e.preventDefault();
    }
    sheet.style.transform = `translateY(${dy}px)`;
  });

  const end = (e) => {
    if (!dragging || (e.pointerId !== undefined && e.pointerId !== id)) return;
    dragging = false;
    if (captured) { try { sheet.releasePointerCapture(id); } catch {} captured = false; }
    const speed = dy / Math.max(1, performance.now() - startT);
    if (dy > CLOSE_AT || (dy > 24 && speed > FLICK)) {
      sheet.style.transition = 'transform .18s ease-in';
      sheet.style.transform = `translateY(${Math.max(sheet.offsetHeight, dy + 200)}px)`;
      setTimeout(() => sheet.close(), 150);
    } else {
      reset(true);
    }
    // A drag still ends in a click, which would fire whatever row you let go over.
    if (Math.abs(dy) > 6) {
      const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      sheet.addEventListener('click', swallow, true);
      setTimeout(() => sheet.removeEventListener('click', swallow, true), 0);
    }
  };
  sheet.addEventListener('pointerup', end);
  sheet.addEventListener('pointercancel', end);
  sheet.addEventListener('close', () => { reset(false); lockPage(false); });
}

function showMore(draft) {
  const m = $('#sheet');
  const who = me(draft);
  const base = `#/d/${draft.id}`;
  m.innerHTML = `<div class="grabber"></div>
    ${who
      ? `<a draggable="false" class="me-row" href="${base}/account">${mgrFace(draft, who.managerId, 'md')}
          <div><div class="nm2">${esc(who.name)}</div><div class="tiny muted">Account, notifications and appearance</div></div>
          <span class="chev" style="margin-left:auto">&rsaquo;</span></a>`
      : `<button class="srow" id="sheetLogin"><span class="ic">${SHEET_ICON.login}</span>Manager login<span class="chev">&rsaquo;</span></button>`}
    <h4>Tournament</h4>
    <a draggable="false" class="srow" href="${base}/rules"><span class="ic">${SHEET_ICON.rules}</span>Rules and payouts<span class="chev">&rsaquo;</span></a>
    <a draggable="false" class="srow" href="${recordsHref()}"><span class="ic">${SHEET_ICON.stats}</span>Stats and past winners<span class="chev">&rsaquo;</span></a>
    <a draggable="false" class="srow" href="#/schedule"><span class="ic">${SHEET_ICON.calendar}</span>PGA Tour schedule<span class="chev">&rsaquo;</span></a>
    <h4>Settings</h4>
    <a draggable="false" class="srow" href="${base}/account"><span class="ic">${SHEET_ICON.account}</span>Account<span class="chev">&rsaquo;</span></a>
    <a draggable="false" class="srow" href="#/admin"><span class="ic">${SHEET_ICON.admin}</span>Admin<span class="chev">&rsaquo;</span></a>
    <p class="sheet-ver">App Version ${APP_VERSION}</p>`;
  openBottomSheet(m);
  let verTaps = 0, verAt = 0;
  $('.sheet-ver', m).onclick = () => {
    verTaps = Date.now() - verAt < 1500 ? verTaps + 1 : 1;
    verAt = Date.now();
    if (verTaps < 5) return;
    verTaps = 0;
    const on = !store.get('scrubDebug');
    store.set('scrubDebug', on);
    if (!on) $('#scrubDbg')?.remove();
    toast(on ? 'Tab bar log on' : 'Tab bar log off');
    scrubLog(`log on, ${navigator.userAgent.match(/(iPhone|Android)[^;)]*/)?.[0] || 'desktop'}, width ${innerWidth}`);
  };
  // A link inside a dialog needs the dialog closed first, or the page changes behind it.
  $$('a.srow, a.me-row', m).forEach((a) => (a.onclick = () => m.close()));
  if ($('#sheetLogin')) $('#sheetLogin').onclick = () => { m.close(); identify(draft).then(() => route()); };
  m.onclick = (e) => { if (clickedOutside(m, e)) m.close(); };
}

function fmtAgo(iso) {
  if (!iso) return 'earlier';
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return 'a moment ago';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
const skeleton = (rows = 6) => `<div class="card"><div class="sk-wrap">${Array.from({ length: rows }, (_, i) =>
  `<div class="sk" style="width:${[92, 78, 85, 70, 88, 64, 80, 74][i % 8]}%"></div>`).join('')}</div></div>`;

const skelHero = () => `<div class="hero"><div><div class="sk sk-title"></div>
  <div class="row" style="gap:8px;margin-top:12px"><div class="sk sk-pill"></div><div class="sk sk-pill" style="width:76px"></div></div></div></div>`;

// Tapping a tab should show the shape of the next page straight away, not leave the old one
// sitting there while the data loads. Rough placeholders, sized like what is about to arrive.
const PENDING_ROWS = { draft: 9, leaderboard: 7, cut: 5, field: 9, rules: 8, history: 8, admin: 4, account: 4 };
let pendingTimer = null;
const cancelPending = () => { clearTimeout(pendingTimer); pendingTimer = null; };
const viewOf = (parts) => {
  if (parts[0] === 'd' && parts[1]) return parts[2] === 'sidebet' ? 'leaderboard' : parts[2] || null;
  if (parts[0] === 'history' || parts[0] === 'admin') return parts[0];
  return parts.length ? undefined : null;
};
// The tab lights up the instant it is tapped. The placeholders only appear if the data is slow
// enough that the wait is noticeable, so a quick hop between tabs doesn't flash grey at you.
function startPending(parts) {
  cancelPending();
  const view = viewOf(parts);
  if (view === undefined) return;
  if (parts[0] === 'd' && parts[1]) {
    const known = loadedDraft?.id === parts[1] ? loadedDraft : null;
    setTabs({ id: parts[1], settings: known?.settings }, view);
  }
  pendingTimer = setTimeout(() => paintPending(parts, view), 180);
}
function paintPending(parts, view) {
  const known = parts[0] === 'd' ? index.drafts.find((x) => x.id === parts[1]) : null;
  const hero = known
    ? `<div class="hero"><div><h1>${esc(known.name)}</h1><div class="row" style="gap:8px;margin-top:12px"><div class="sk sk-pill"></div><div class="sk sk-pill" style="width:76px"></div></div></div></div>`
    : skelHero();
  if (view === 'draft') {
    app.innerHTML = `${hero}<div class="card" style="margin-bottom:14px"><div class="sk-wrap"><div class="sk" style="height:20px;width:40%"></div><div class="sk" style="height:26px;width:62%"></div></div></div>${skeleton(8)}`;
    return;
  }
  if (view === 'room') { app.innerHTML = `<div class="room"><div class="room-body">${skeleton(9)}</div></div>`; return; }
  app.innerHTML = hero + skeleton(PENDING_ROWS[view] || 6);
}

// How the draft order came about, in plain words. Shown to the admin and to every manager.
function orderNote(d, { short = false } = {}) {
  const o = d.orderSet;
  if (!o?.at) return short ? '' : 'Not set yet, so this is the order the managers were added in.';
  const when = new Date(o.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (o.how !== 'random') return `Order set by hand on ${when}.`;
  const again = o.rolls > 1 ? ` Randomized ${o.rolls} times in all.` : '';
  return `${short ? 'Randomized by the app' : 'Order randomized by the app'} on ${when}.${again}`;
}

const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

const pctTxt = (p) => (p > 0 && p < 0.005 ? '<1%' : `${Math.round(p * 100)}%`);
const bar = (p, cls = '') => `<span class="probbar ${cls}"><i style="width:${Math.max(2, Math.round(p * 100))}%"></i></span>`;

// The cut-line cards, read left to right by score with the likeliest one highlighted.
function cutlineCards(lines) {
  const best = lines.reduce((a, b) => (b.pct > a.pct ? b : a), lines[0] || { pct: -1 });
  return [...lines].sort((a, b) => a.score - b.score).map((l) => `<div class="cutline ${l === best ? 'top' : ''}">
    <div class="score ${parCls(l.score)}">${esc(fmtPar(l.score))}</div>
    <div class="pct">${pctTxt(l.pct)}</div>${bar(l.pct)}</div>`).join('');
}

function renderCut(draft) {
  app.innerHTML = `<div class="hero"><div><h1>Projected Cut</h1><div class="meta" id="cMeta"></div></div></div><div id="cutBody">${skeleton(5)}</div>`;
  const draw = async (pre) => {
    if (!$('#cutBody')) return;
    const c = pre || await api('GET', `/draft/${draft.id}/cut`);
    if (!$('#cutBody')) return;   // left the page while the projection was loading
    const rule = c.rule || draft.settings.cut || { top: 65, ties: true };
    $('#cMeta').innerHTML = `<span class="pill ${c.final ? '' : 'live'}">${c.final ? 'Cut is final' : 'Projected'}</span>
      <span class="pill">Top ${rule.top}${rule.ties ? ' and ties' : ''}</span>
      ${c.fetchedAt ? `<span class="tiny muted">Updated ${new Date(c.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>` : ''}`;
    if (!c.available) {
      $('#cutBody').outerHTML = `<div id="cutBody" class="card pad muted">${esc(c.reason || 'No projection yet.')}</div>`;
      return;
    }
    // One block per manager: the count up top, then their golfers from safest to shakiest,
    // across the full width of the card so they read in order instead of in ragged columns.
    const chip = (g) => `<span class="gchip ${g.pct === null ? 'out' : g.pct >= 0.9 ? 'safe' : g.pct <= 0.1 ? 'gone' : 'bub'}">${esc(g.name.split(' ').slice(-1)[0])}<b>${g.pct === null ? '-' : pctTxt(g.pct)}</b></span>`;
    const mine = me(draft)?.managerId;
    const mgrRows = (c.managers || []).map((m) => {
      const golfers = [...m.golfers].sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));
      return `<div class="cutmgr ${m.managerId === mine ? 'mine' : ''}">
        <div class="cutmgr-h">${mgrFace(draft, m.managerId, 'sm')}<b>${esc(m.manager)}</b>
          <span class="cutmgr-n"><b>${c.final ? m.expected.toFixed(0) : m.expected.toFixed(1)}</b><span class="muted tiny"> of ${m.golfers.length}</span></span></div>
        <div class="chips2">${golfers.map(chip).join('')}</div></div>`;
    }).join('');
    const managers = `<section class="card"><div class="pad" style="padding-bottom:6px"><h2 style="margin:0">${c.final ? 'Golfers through the cut' : 'Projected to survive the cut'}</h2>
      <p class="tiny muted" style="margin:4px 0 0">${c.final ? 'Out of each manager\'s 8 playing golfers.' : 'Expected number of each manager\'s 8 playing golfers to make the weekend, then each golfer\'s chance, safest first.'}</p></div>
      <div class="cutmgrs">${mgrRows}</div></section>`;
    if (c.final) {
      $('#cutBody').outerHTML = `<div id="cutBody" class="stack">
        <div class="notice">Cut line: <b>${esc(fmtPar(c.line))}</b> · ${c.madeCount} golfers made the weekend.</div>
        ${managers}</div>`;
      return;
    }
    const lines = `<section class="card pad"><h2 style="margin:0 0 10px">Projected Cutline</h2>
      <div class="cutlines">${cutlineCards(c.lines)}</div>
      <p class="tiny muted" style="margin:12px 0 0">Our estimate from live scores, run ${c.sims.toLocaleString()} times. The field is scoring ${c.fieldPerHole >= 0 ? '+' : ''}${(c.fieldPerHole * 18).toFixed(1)} per round so far. Golfers are treated as equally skilled from here, so the cut number is firmer than any one golfer's odds.</p></section>`;
    // Who drafted each bubble golfer, matched on ESPN id so a name spelling never breaks it.
    const owner = new Map();
    (c.managers || []).forEach((m) => m.golfers.forEach((g) => {
      if (g.id) owner.set(String(g.id), m);
      owner.set(`n:${g.name.toLowerCase()}`, m); // fallback while a cached projection predates the id
    }));
    const bubble = c.bubble.length ? `<section class="card"><div class="pad" style="padding-bottom:6px"><h2 style="margin:0">On the bubble</h2>
      <p class="tiny muted" style="margin:4px 0 0">Golfers whose weekend is still in doubt. Drafted ones are tagged with the manager who has them.</p></div>
      <div class="table-wrap"><table class="bubble-table"><thead><tr><th>Golfer</th><th>Manager</th><th class="c">Score</th><th class="c hide-sm">Holes left</th><th class="num">Makes cut</th><th class="hide-sm" style="width:120px"></th></tr></thead><tbody>
      ${c.bubble.map((b) => {
        const o = owner.get(String(b.id)) || owner.get(`n:${b.name.toLowerCase()}`);
        const [bg, fg] = o ? mgrColor(draft, o.managerId) : [];
        const tag = o ? `<span class="mtag" style="background:${bg};color:${fg}">${esc(o.manager)}</span>` : '';
        return `<tr class="${o ? 'owned' : ''}" ${o ? `style="--c:${bg}"` : ''}>
          <td class="g">${esc(b.name)}</td>
          <td>${tag}</td>
          <td class="c ${parCls(b.toPar)}">${esc(fmtPar(b.toPar))}</td><td class="c hide-sm muted">${b.left}</td>
          <td class="num"><b>${pctTxt(b.pct)}</b></td><td class="hide-sm">${bar(b.pct, 'wide')}</td></tr>`;
      }).join('')}
      </tbody></table></div></section>` : '';
    $('#cutBody').outerHTML = `<div id="cutBody" class="stack">${lines}${managers}${bubble}</div>`;
  };
  const warmCut = peek(`/draft/${draft.id}/cut`);
  if (warmCut) draw(warmCut).catch(() => {});
  guard(() => draw());
  if (draft.status !== 'final') every(() => draw().catch(() => {}), 60_000);
}

function renderField(draft) {
  let filter = 'all';          // 'all' | 'drafted' | 'undrafted' | 'teams'
  let teams = new Set();       // manager ids, when filter is 'teams'
  let sort = { col: 'pos', dir: 1 };
  let search = '';
  let data = null;
  const mgrName = (id) => draft.managers.find((m) => m.id === id)?.name || '';
  app.innerHTML = `<div class="hero"><div><h1>Field</h1><div class="meta" id="fMeta"></div></div>
      <input id="fSearch" type="search" placeholder="Search golfers" autocomplete="off" style="min-width:0;width:220px;max-width:100%" /></div>
    <div class="filterbar"><button type="button" class="btn filterbtn" id="filterBtn" aria-haspopup="dialog"></button><span class="tiny muted" id="fCount"></span></div>
    <div id="fErr"></div>
    <div class="card"><div class="table-wrap" id="fTable">${skeleton(8)}</div></div>
    <p class="tiny muted" style="margin:10px 2px">Colored rows are drafted golfers. <b>BU</b> = backup pick (rounds ${draft.settings.starters + 1}+). <b>SUB</b> = backup who replaced a withdrawal and is counting. Tap a golfer for their scorecard.</p>`;
  $('#fSearch').oninput = (e) => { search = e.target.value.toLowerCase(); drawTable(); };

  const statusRank = (g) => (g.status === 'active' ? 0 : g.status === 'cut' ? 1 : 2);
  const tot = (g) => (g.rounds || []).reduce((a, r) => a + (r || 0), 0) + (g.status === 'active' ? g.currentStrokes || 0 : 0);
  const sorters = {
    pos: (a, b) => statusRank(a) - statusRank(b) || a.sortOrder - b.sortOrder,
    player: (a, b) => a.name.localeCompare(b.name),
    mgr: (a, b) => (a.owner ? 0 : 1) - (b.owner ? 0 : 1) || mgrName(a.owner?.managerId).localeCompare(mgrName(b.owner?.managerId)) || a.sortOrder - b.sortOrder,
    score: (a, b) => statusRank(a) - statusRank(b) || (a.toPar ?? 999) - (b.toPar ?? 999) || a.sortOrder - b.sortOrder,
    r0: null, r1: null, r2: null, r3: null,
    tot: (a, b) => statusRank(a) - statusRank(b) || (tot(a) || 9999) - (tot(b) || 9999),
  };
  const roundSort = (i) => (a, b) => (a.rounds[i] || 999) - (b.rounds[i] || 999) || a.sortOrder - b.sortOrder;

  // One control instead of a row of pills: it names the current filter and opens a menu.
  function filterOptions() {
    const counts = {};
    data.golfers.forEach((g) => { if (g.owner) counts[g.owner.managerId] = (counts[g.owner.managerId] || 0) + 1; });
    const drafted = data.golfers.filter((g) => g.owner).length;
    return [
      { group: 'Everyone' },
      { id: 'all', label: 'All golfers', n: data.golfers.length },
      { id: 'drafted', label: 'Drafted', n: drafted },
      { group: 'Teams' },
      ...draft.managers.map((m) => ({ id: m.id, label: m.name, n: counts[m.id] || 0, color: mgrColor(draft, m.id)[0] })),
      { group: '' },
      { id: 'undrafted', label: 'Undrafted', n: data.golfers.length - drafted },
    ];
  }
  function buttonLabel() {
    if (filter !== 'teams') {
      const o = filterOptions().find((x) => x.id === filter);
      return { text: o ? o.label : 'All golfers', color: null };
    }
    const picked = draft.managers.filter((m) => teams.has(m.id));
    if (picked.length === 1) return { text: picked[0].name, color: mgrColor(draft, picked[0].id)[0] };
    return { text: `${picked.length} teams`, color: null };
  }
  function drawChips() {
    const cur = buttonLabel();
    $('#filterBtn').innerHTML = `${cur.color ? `<i class="mdot" style="background:${cur.color}"></i>` : ''}${esc(cur.text)}
      <svg class="caret-dn" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`;
    $('#filterBtn').onclick = openFilter;
  }
  // Teams can be combined, so the sheet stays open while you tick them off.
  function openFilter() {
    const m = $('#sheet');
    const check = '<svg class="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l5 5 9-11"/></svg>';
    const blank = '<span style="width:20px"></span>';
    const render = () => {
      const isOn = (o) => (o.color ? filter === 'teams' && teams.has(o.id) : filter === o.id);
      m.innerHTML = `<div class="grabber"></div>` + filterOptions().map((o) => o.group !== undefined
        ? (o.group ? `<h4>${esc(o.group)}${o.group === 'Teams' ? '<span class="h4-hint">pick as many as you like</span>' : ''}</h4>` : '<div class="sheet-gap"></div>')
        : `<button class="srow" data-pick-filter="${esc(o.id)}">
            <span class="ic">${o.color ? `<i class="mdot" style="background:${o.color};width:11px;height:11px"></i>` : ''}</span>
            ${esc(o.label)}<span class="val">${o.n}</span>${isOn(o) ? check : blank}</button>`).join('')
        + `<div class="sheet-foot"><button class="btn primary" data-sheet-done>Done</button></div>`;
      $$('[data-pick-filter]', m).forEach((b) => (b.onclick = () => {
        const id = b.dataset.pickFilter;
        if (id === 'all' || id === 'drafted' || id === 'undrafted') {
          filter = id; teams.clear(); m.close();
        } else {
          if (teams.has(id)) teams.delete(id); else teams.add(id);
          filter = teams.size ? 'teams' : 'all';
          render();
        }
        drawChips();
        drawTable();
      }));
      $('[data-sheet-done]', m).onclick = () => m.close();
    };
    render();
    openBottomSheet(m);
    m.onclick = (e) => { if (clickedOutside(m, e)) m.close(); };
  }

  function drawTable() {
    let rows = data.golfers.filter((g) => (filter === 'all' ? true : filter === 'drafted' ? !!g.owner : filter === 'undrafted' ? !g.owner : g.owner && teams.has(g.owner.managerId)));
    if (search) rows = rows.filter((g) => g.name.toLowerCase().includes(search));
    const fn = sort.col.startsWith('r') && sort.col.length === 2 ? roundSort(Number(sort.col[1])) : sorters[sort.col];
    rows = [...rows].sort((a, b) => fn(a, b) * sort.dir);
    if ($('#fCount')) $('#fCount').textContent = `${rows.length} ${rows.length === 1 ? 'golfer' : 'golfers'}${search ? ' match your search' : ''}`;
    const th = (col, label, cls = '') => `<th class="sortable ${cls} ${sort.col === col ? 'sorted' : ''}" data-s="${col}">${label}${sort.col === col ? `<span class="arr">${sort.dir > 0 ? '&#9650;' : '&#9660;'}</span>` : ''}</th>`;
    const started = data.event?.state && data.event.state !== 'pre';
    $('#fTable').innerHTML = rows.length ? `<table class="field-table"><thead><tr>
        ${th('pos', 'Pos')}${th('mgr', 'Manager', 'hide-sm')}${th('player', 'Player')}${th('score', 'Score', 'c')}<th class="c hide-sm">Today</th><th class="c">Thru</th>
        ${[0, 1, 2, 3].map((i) => th(`r${i}`, `R${i + 1}`, 'c hide-sm')).join('')}${th('tot', 'Tot', 'num')}</tr></thead><tbody>
      ${rows.map((g) => {
        const o = g.owner;
        const [bg, fg] = o ? mgrColor(draft, o.managerId) : [];
        const mtag = o ? `<span class="mtag" style="background:${bg};color:${fg}"><span class="mt-n">${esc(mgrName(o.managerId))}</span>${o.subFor ? `<b title="Subbed in for ${esc(o.subFor)}">SUB</b>` : o.backup ? '<b>BU</b>' : ''}</span>` : '';
        const score = g.status === 'active' ? (g.toPar === null ? (started ? '-' : '') : fmtPar(g.toPar)) : `<span class="badge out">${esc(g.status.toUpperCase())}</span>`;
        const thru = g.status !== 'active' ? '' : g.thru || (g.teeTime ? fmtTee(g.teeTime).replace(/^\w+ /, '') : '');
        return `<tr class="${o ? 'owned' : ''} ${g.status !== 'active' ? 'out' : ''}" ${o ? `style="--c:${bg}"` : ''}>
          <td class="tiny muted">${esc(g.pos || '')}</td>
          <td class="hide-sm">${o ? mtag : ''}</td>
          <td class="g"><button type="button" class="g-link" data-card="${esc(g.key)}" data-name="${esc(g.name)}">${esc(g.name)}</button>${o ? `<div class="show-sm">${mtag}</div>` : ''}</td>
          <td class="c ${parCls(g.toPar)}"><b>${score}</b></td>
          <td class="c hide-sm ${parCls(Number(g.today))}">${esc(g.status === 'active' ? g.today || '' : '')}</td>
          <td class="c tiny">${esc(thru)}</td>
          ${[0, 1, 2, 3].map((i) => `<td class="c hide-sm">${g.rounds[i] || ''}</td>`).join('')}
          <td class="num"><b>${tot(g) || ''}</b></td></tr>`;
      }).join('')}</tbody></table>` : `<div class="pad muted">${data.golfers.length ? 'No golfers match.' : 'The field has not been loaded yet.'}</div>`;
    $$('#fTable th.sortable').forEach((h) => (h.onclick = () => {
      const col = h.dataset.s;
      sort = sort.col === col ? { col, dir: -sort.dir } : { col, dir: 1 };
      drawTable();
    }));
    $$('#fTable .g-link').forEach((b) => (b.onclick = () => {
      const g = data.golfers.find((x) => x.key === b.dataset.card);
      showScorecard(draft, b.dataset.card, b.dataset.name, g ? { ...g, teamToPar: g.toPar, subFor: g.owner?.subFor } : null);
    }));
  }

  const load = async (pre) => {
    if (!$('#fTable')) return;
    const got = pre || await api('GET', `/draft/${draft.id}/field`);
    if (!$('#fTable')) return;   // left the page while the field was loading
    data = got;
    const st = data.event?.state;
    $('#fMeta').innerHTML = `<span class="pill ${st === 'in' ? 'live' : ''}">${st === 'in' ? 'Live' : st === 'post' ? 'Round complete' : 'Not started'}</span>
      ${data.event?.par ? `<span class="pill">Par ${data.event.par}</span>` : ''}
      ${data.fetchedAt ? `<span class="tiny muted">Updated ${new Date(data.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>` : ''}`;
    $('#fErr').innerHTML = data.error ? `<div class="notice bad" style="margin-bottom:12px">${esc(data.error)}</div>` : '';
    drawChips();
    drawTable();
  };
  const warmField = peek(`/draft/${draft.id}/field`);
  if (warmField) load(warmField).catch(() => {});
  guard(() => load());
  if (draft.status !== 'final') every(() => load().catch(() => {}), 60_000);
}

function renderRules(draft) {
  const s = draft.settings;
  const pay = (draft.payouts || []).filter((p) => p.place || p.prize);
  app.innerHTML = `<div class="rules card pad stack" style="padding:28px">
    <div style="text-align:center"><h1>Fantasy Golf Draft Rules</h1><p class="muted">${esc(draft.name)}</p>${draft.entryFee ? `<span class="fee">ENTRY FEE: ${esc(draft.entryFee)}</span>` : ''}${draft.entryFee && draft.paid ? `<p class="tiny muted" style="margin:8px 0 0">${Object.keys(draft.paid).filter((k) => draft.managers.some((m) => m.id === k)).length} of ${draft.managers.length} paid</p>` : ''}</div>
    <section><h2>Draft</h2><ul>
      <li>Draft order is randomly generated before the draft begins.</li>
      <li>The draft is a snake format (1 to ${draft.managers.length}, then ${draft.managers.length} to 1, and so on).</li>
      <li>Each golfer can only be drafted once. No duplicates across teams.</li>
      <li>Everyone drafts ${s.rounds} golfers. Rounds ${s.starters + 1}${s.rounds > s.starters + 1 ? ` and ${s.rounds}` : ''} are for substitutions only.</li>
      <li>Your round ${s.starters + 1} pick is only used if one of your golfers from rounds 1 to ${s.starters} withdraws before their first tee shot. ${s.rounds > s.starters + 1 ? `Your round ${s.starters + 2} pick covers a second withdrawal.` : ''}</li>
      <li>Once your golfer records their first swing in the tournament, no substitutes can be activated.</li>
      <li>If your golfer withdraws before their first swing but your round ${s.starters + 1} golfer has already started, your round ${s.starters + 1} golfer is still used.</li>
    </ul></section>
    <section><h2>Scoring</h2><ul>
      <li>Only ${s.starters} golfers are eligible to score for your team.</li>
      <li>Of those, the ${s.counting} lowest total scores count toward your team total.</li>
      <li>Any golfer who misses the cut, withdraws, or is disqualified receives an automatic score of ${s.penalty} for each round missed.</li>
      <li>The team with the lowest combined score after 72 holes wins.</li>
    </ul></section>
    <section><h2>Tiebreaker</h2><p>If two or more teams are tied for 1st, 2nd, or 3rd after the final round:</p><ol>
      <li>Compare the total strokes of the top 2 golfers on each tied team.</li><li>If still tied, compare the top 4 golfers.</li><li>If still tied, compare the top 6 golfers.</li><li>If still tied, compare the top 8 golfers.</li></ol>
      <p>If a tie remains, tied teams split the 1st or 2nd place payout evenly. For a tie in 3rd, each tied manager pays half the entry and no prize is awarded.</p></section>
    <section><h2>Win chance and the projected cut</h2>
      <p>Two numbers in this app are estimates the app works out, not league rules. Both come from the same method: the app takes the live scores, plays the rest of the tournament out ${(3000).toLocaleString()} times, and counts how often each result happens.</p>
      <ul>
        <li><b>Win chance</b> on the Standings tab is how often a manager finishes first across those runs. <b>Top ${(draft.payouts || []).length || 3}</b> is how often they finish in the money. Each run includes who misses the cut and takes ${s.penalty}s for rounds 3 and 4, and counts each team's best ${s.counting} of ${s.starters}, exactly like real scoring.</li>
        ${draft.settings?.hasCut === false ? '<li>This event has no cut. Everyone plays all four rounds, so there is no Cut tab and nobody is given the missed round score for a weekend they were never going to miss.</li>' : '<li><b>Projected cutline</b> on the Cut tab is the same idea applied to the cut: the score the cut falls on, and each golfer\'s chance of making the weekend.</li>'}
      </ul>
      <p>The one thing to know: from the current hole onward every golfer is treated as equally likely to score well. The app does not know that one player is better than another, only where they stand and how many holes are left. So the numbers are rough on Thursday and sharpen as the week goes on, and they are for arguing over, not for settling anything.</p>
    </section>
    ${pay.length ? `<section><h2>Payout Structure</h2><div class="table-wrap"><table><thead><tr><th>Place</th><th>Prize</th></tr></thead><tbody>${pay.map((p) => `<tr><td>${esc(p.place)}</td><td>${esc(p.prize)}</td></tr>`).join('')}</tbody></table></div><p class="tiny muted">Payout structure is subject to change each tournament.</p></section>` : ''}
    ${draft.sideBet?.entry || draft.sideBet?.payout ? `<section><h2>Side Bet</h2><ul><li>Entry: ${esc(draft.sideBet.entry || '-')}. Payout: ${esc(draft.sideBet.payout || '-')}.</li><li>The manager whose single best backup golfer (rounds ${s.starters + 1} to ${s.rounds}) has the lowest score wins.</li><li>Ties go to the better second backup.</li></ul></section>` : ''}
  </div>`;
}

// ---------- history ----------
// ---------- stats ----------
// Five years of tournaments in one place. Three sections rather than one long page, because on a
// phone the interesting number should never be six scrolls down.
let statsTab = 'managers';
let statsScope = 'majors';
let h2hA = null;
let h2hB = null;
let golferTab = 'picked';

async function renderStats() {
  const [bundle] = await Promise.all([api('GET', '/stats'), loadIndex()]);
  if (!bundle.all?.tournaments) {
    app.innerHTML = `${recordsSwitch('stats')}<div class="hero"><div><h1>Stats</h1></div></div>
      <div class="card pad" style="text-align:center;padding:40px 16px"><p class="muted" style="margin:0">Nothing to count yet. Stats build themselves once a tournament is finalized.</p></div>`;
    return;
  }
  // All three scopes arrive together, so switching between them is a redraw rather than a wait.
  const SCOPES = [['majors', 'Majors'], ['all', 'All'], ['regular', 'Regular']];
  const have = SCOPES.filter(([k]) => bundle[k]?.tournaments);
  if (!have.some(([k]) => k === statsScope)) statsScope = have[0]?.[0] || 'all';

  const avatars = new Map(Object.entries(bundle.avatars || {}));
  const face = (key, name, cls = 'sm') => statsFace(bundle.avatars || {}, key, name, cls);

  // Everything below reads these, and they are refreshed on every draw so a change of scope
  // reaches each table without the page being rebuilt from scratch.
  let stats, faces, span;
  const scopeLabel = () => {
    const n = stats.tournaments;
    const word = n === 1 ? 'tournament' : 'tournaments';
    if (statsScope === 'majors') return `${n} ${n === 1 ? 'major' : 'majors'}`;
    if (statsScope === 'regular') return `${n} regular ${word}`;
    return `${n} ${word}`;
  };
  const scopeBar = () => (have.length > 1
    ? `<div class="seg st-scope">${have.map(([k, label]) => `<button type="button" class="btn ${k === statsScope ? 'on' : ''}" data-scope="${k}">${label}<i>${bundle[k].tournaments}</i></button>`).join('')}</div>`
    : '');

  const draw = () => {
    stats = bundle[statsScope] || bundle.all;
    faces = new Map(stats.career.map((c) => [c.key, c]));
    span = stats.years.length > 1 ? `${stats.years[0]} to ${stats.years[stats.years.length - 1]}` : String(stats.years[0] || '');
    // Whoever is signed in on this device opens the matchup, against the most decorated rival.
    // A scope can leave one of them out, so both are checked every time.
    const mine = store.get('me')?.name;
    if (!h2hA || !stats.career.some((c) => c.key === h2hA)) {
      h2hA = (mine && stats.career.find((c) => personSlug(c.name) === personSlug(mine))?.key) || stats.career[0]?.key || null;
    }
    if (!h2hB || h2hB === h2hA || !stats.career.some((c) => c.key === h2hB)) {
      h2hB = stats.career.find((c) => c.key !== h2hA)?.key || null;
    }
    app.innerHTML = `${recordsSwitch('stats')}<div class="hero"><div><h1>Stats</h1>
        <div class="meta"><span class="pill">${scopeLabel()}</span><span class="pill">${span}</span><span class="pill">${stats.picks.toLocaleString()} picks</span></div></div></div>
      ${scopeBar()}
      <div class="seg g-seg" id="stSeg" style="margin-top:0">
        <button type="button" class="btn ${statsTab === 'managers' ? 'on' : ''}" data-st="managers">Managers</button>
        <button type="button" class="btn ${statsTab === 'drafting' ? 'on' : ''}" data-st="drafting">Drafting</button>
        <button type="button" class="btn ${statsTab === 'golfers' ? 'on' : ''}" data-st="golfers">Golfers</button>
      </div>
      <div class="g-body">${statsTab === 'managers' ? managersTab() : statsTab === 'drafting' ? draftingTab() : golfersTab()}</div>`;
    $$('[data-st]').forEach((b) => (b.onclick = () => { statsTab = b.dataset.st; draw(); }));
    $$('[data-scope]').forEach((b) => (b.onclick = () => { statsScope = b.dataset.scope; draw(); window.scrollTo({ top: 0, behavior: 'instant' }); }));
    $$('[data-side]').forEach((sel) => (sel.onchange = () => {
      if (sel.dataset.side === 'a') h2hA = sel.value; else h2hB = sel.value;
      draw();
      const el = $(`[data-side="${sel.dataset.side}"]`);
      if (el) el.focus({ preventScroll: true });
    }));
    $$('[data-gt]').forEach((b) => (b.onclick = () => { golferTab = b.dataset.gt; draw(); }));
  };

  // ----- managers -----
  function managersTab() {
    const top = stats.career[0];
    const rows = stats.career.map((c) => `<tr>
      <td><a class="st-who" href="#/m/${encodeURIComponent(c.key)}">${face(c.key, c.name)}<b>${esc(c.name)}</b></a></td>
      <td class="num">${c.played}</td>
      <td class="num"><b>${c.wins}</b></td>
      <td class="num hide-s">${c.second}</td>
      <td class="num hide-s">${c.third}</td>
      <td class="num">${c.avgFinish}</td>
      <td class="num">${ratingBar(c.rating)}</td>
    </tr>`).join('');
    return `${top ? `<div class="st-lead card">${face(top.key, top.name, 'lg')}
        <div><div class="tiny muted">Most wins</div><div class="st-big">${esc(top.name)}</div>
        <div class="tiny muted">${top.wins} from ${top.played}, ${top.podiums} ${top.podiums === 1 ? 'time' : 'times'} on the podium</div></div></div>` : ''}
      <h2 class="st-h">The record book</h2>
      <div class="card"><div class="table-wrap"><table class="st-table">
        <thead><tr><th>Manager</th><th class="num">Played</th><th class="num">Won</th><th class="num hide-s">2nd</th><th class="num hide-s">3rd</th><th class="num">Avg</th><th class="num" style="min-width:104px">Rating</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
        <p class="st-note">Rating puts every finish on the same scale, so winning a field of four is not worth the same as winning a field of ten. 100 is a win, 0 is last.</p>
      </div>
      ${majorsCard()}
      ${h2hCard()}`;
  }

  function majorsCard() {
    const { majors, wins } = stats.majors;
    const get = (k, m) => wins.find((w) => w.key === k && w.major === m)?.wins || 0;
    const winners = stats.career.filter((c) => c.wins);
    return `<h2 class="st-h">Who owns what</h2>
      <div class="card"><div class="table-wrap"><table class="st-table stick own">
        <thead><tr><th>Manager</th>${majors.map((m) => `<th class="c">${esc(shortMajor(m.name))}</th>`).join('')}</tr></thead>
        <tbody>${winners.map((c) => `<tr><td><div class="st-who">${face(c.key, c.name)}<b>${esc(c.name)}</b></div></td>
          ${majors.map((m) => { const n = get(c.key, m.name); return `<td class="c">${n ? `<span class="st-trophy">${n}</span>` : '<span class="muted">-</span>'}</td>`; }).join('')}</tr>`).join('')}
        </tbody></table></div>
        <p class="st-note">${majors.map((m) => `${shortMajor(m.name)} ${m.played}`).join(' &middot; ')} played.</p>
      </div>`;
  }

  function h2hCard() {
    const all = stats.career;
    if (all.length < 2) return '';
    const left = all.find((c) => c.key === h2hA) || all[0];
    const right = all.find((c) => c.key === h2hB && c.key !== left.key) || all.find((c) => c.key !== left.key);
    h2hA = left.key;
    h2hB = right.key;

    const pair = stats.h2h.find((p) => (p.a === left.key && p.b === right.key) || (p.b === left.key && p.a === right.key));
    const flip = pair && pair.a !== left.key;
    const lw = pair ? (flip ? pair.bWins : pair.aWins) : 0;
    const rw = pair ? (flip ? pair.aWins : pair.bWins) : 0;
    const ties = pair?.ties || 0;
    const met = lw + rw + ties;

    const pick = (side, chosen, other) => `<label class="st-pick">
      <select data-side="${side}" aria-label="${side === 'a' ? 'First manager' : 'Second manager'}">
        ${all.map((c) => `<option value="${esc(c.key)}" ${c.key === chosen.key ? 'selected' : ''} ${c.key === other.key ? 'disabled' : ''}>${esc(c.name)}</option>`).join('')}
      </select></label>`;

    const meetings = (pair?.meetings || []).map((m) => {
      const a = flip ? m.bRank : m.aRank;
      const b = flip ? m.aRank : m.bRank;
      return `<div class="st-meet">
        <div class="st-meet-n">${esc(m.name)}</div>
        <div class="st-meet-r ${a < b ? 'win' : ''}">${ordinal(a)}</div>
        <div class="st-meet-r ${b < a ? 'win' : ''}">${ordinal(b)}</div>
      </div>`;
    }).join('');

    return `<h2 class="st-h">Head to head</h2>
      <div class="card pad st-vs">
        <div class="st-picks">${pick('a', left, right)}<span class="st-vs-x">vs</span>${pick('b', right, left)}</div>
        ${met ? `<div class="st-board">
            <div class="st-side"><div class="st-tally ${lw > rw ? 'win' : ''}">${lw}</div>${face(left.key, left.name, 'md')}<div class="st-side-n">${esc(left.name)}</div></div>
            <div class="st-dash">-</div>
            <div class="st-side"><div class="st-tally ${rw > lw ? 'win' : ''}">${rw}</div>${face(right.key, right.name, 'md')}<div class="st-side-n">${esc(right.name)}</div></div>
          </div>
          <p class="st-sub">${met} tournament${met === 1 ? '' : 's'} together${ties ? `, ${ties} finished level` : ''}</p>
          <div class="st-meets"><div class="st-meet head"><div class="st-meet-n">Tournament</div><div class="st-meet-r">${esc(left.name)}</div><div class="st-meet-r">${esc(right.name)}</div></div>${meetings}</div>`
        : `<div class="st-board empty"><p class="muted" style="margin:0">${esc(left.name)} and ${esc(right.name)} have never played the same tournament.</p></div>`}
      </div>`;
  }

  // ----- drafting -----
  function draftingTab() {
    const d = stats.drafting;
    const real = d.filter((x) => x.picks >= 40);
    const best = [...real].sort((a, b) => b.cutPct - a.cutPct)[0];
    const loose = [...real].sort((a, b) => b.firstRoundCutPct - a.firstRoundCutPct)[0];
    const steal = stats.steals[0];
    return `<div class="st-cards">
        ${best ? statCard(face(best.key, best.name, 'md'), best.name, `${best.cutPct}% of picks made the cut`, 'Most reliable') : ''}
        ${steal ? statCard(face(steal.key, steal.manager, 'md'), steal.golfer, `${steal.manager} took him in round ${steal.round} and he finished ${ordinal(steal.pos)}`, 'Best steal') : ''}
        ${loose ? statCard(face(loose.key, loose.name, 'md'), loose.name, `${loose.firstRoundCutPct}% of his first round picks missed the cut`, 'Most first round busts') : ''}
      </div>
      <h2 class="st-h">Picking record</h2>
      <div class="card"><div class="table-wrap"><table class="st-table">
        <thead><tr><th>Manager</th><th class="num hide-s">Picks</th><th class="num">Made cut</th><th class="num">Top 10</th><th class="num hide-s">Avg finish</th><th class="num">R1 busts</th></tr></thead>
        <tbody>${d.map((m) => `<tr>
          <td><div class="st-who">${face(m.key, m.name)}<b>${esc(m.name)}</b></div></td>
          <td class="num hide-s">${m.picks}</td>
          <td class="num">${m.cutPct}%</td>
          <td class="num">${m.top10Pct}%</td>
          <td class="num hide-s">${m.avgPlace ?? '-'}</td>
          <td class="num ${m.firstRoundCutPct >= 30 ? 'bad-n' : ''}">${m.firstRoundCutPct}%</td>
        </tr>`).join('')}</tbody></table></div>
        <p class="st-note">R1 busts is how often a first round pick went home after Friday.</p>
      </div>
      <h2 class="st-h">Steals</h2>
      <div class="card"><div class="st-list">${stats.steals.map((x) => `<div class="st-row">
          <div class="st-who">${face(x.key, x.manager)}<div><div class="st-nm">${esc(x.golfer)}</div><div class="tiny muted">${esc(x.manager)} &middot; ${esc(x.tournament.name)}</div></div></div>
          <div class="st-pair"><b>${x.pos === null ? '-' : ordinal(x.pos)}</b><span>round ${x.round}</span></div>
        </div>`).join('')}</div>
        <p class="st-note">Taken in round 5 or later and still finished top 10.</p>
      </div>
      <h2 class="st-h">Busts</h2>
      <div class="card"><div class="st-list">${stats.busts.map((x) => `<div class="st-row">
          <div class="st-who">${face(x.key, x.manager)}<div><div class="st-nm">${esc(x.golfer)}</div><div class="tiny muted">${esc(x.manager)} &middot; ${esc(x.tournament.name)}</div></div></div>
          <div class="st-pair"><b class="bad-n">Cut</b><span>round ${x.round}</span></div>
        </div>`).join('')}</div>
        <p class="st-note">Gone by the weekend, and taken in the first two rounds.</p>
      </div>
      <h2 class="st-h">Does picking first help?</h2>
      <div class="card"><div class="table-wrap"><table class="st-table">
        <thead><tr><th class="c">Slot</th><th class="num">Drafted from</th><th class="num">Wins</th><th class="num" style="min-width:104px">Rating</th></tr></thead>
        <tbody>${stats.draftPos.map((p) => `<tr><td class="c"><b>${p.pos}</b></td><td class="num">${p.n}</td><td class="num">${p.wins}</td><td class="num">${ratingBar(p.rating)}</td></tr>`).join('')}</tbody>
      </table></div><p class="st-note">${draftPosVerdict()}</p></div>`;
  }

  function draftPosVerdict() {
    const solid = stats.draftPos.filter((p) => p.n >= 8);
    if (solid.length < 2) return 'Not enough drafts yet to say.';
    const hi = solid.reduce((a, b) => (b.rating > a.rating ? b : a));
    const lo = solid.reduce((a, b) => (b.rating < a.rating ? b : a));
    return hi.rating - lo.rating < 12
      ? `Barely. Across ${stats.tournaments} drafts the slots finish within ${hi.rating - lo.rating} rating points of each other.`
      : `Slot ${hi.pos} has done best at ${hi.rating} and slot ${lo.pos} worst at ${lo.rating}. On ${stats.tournaments} drafts that gap is still as likely to be luck as an edge.`;
  }

  // ----- golfers -----
  function golfersTab() {
    const g = stats.golfers;
    const list = golferTab === 'picked' ? g.mostPicked : golferTab === 'best' ? g.best : g.worst;
    const note = golferTab === 'picked'
      ? 'By how often somebody called their name. Where the count ties, the better average finish comes first.'
      : golferTab === 'best'
        ? 'Average finishing place when drafted. Four picks or more.'
        : 'The ones who keep letting everybody down. Four picks or more.';
    return `<div class="seg g-seg" style="margin-top:0">
        <button type="button" class="btn ${golferTab === 'picked' ? 'on' : ''}" data-gt="picked">Most picked</button>
        <button type="button" class="btn ${golferTab === 'best' ? 'on' : ''}" data-gt="best">Best return</button>
        <button type="button" class="btn ${golferTab === 'worst' ? 'on' : ''}" data-gt="worst">Worst</button>
      </div>
      <div class="card" style="margin-top:10px"><div class="table-wrap"><table class="st-table">
        <thead><tr><th>Golfer</th><th class="num">Picks</th><th class="num">Made cut</th><th class="num">Avg finish</th><th class="num hide-s">Wins</th></tr></thead>
        <tbody>${list.map((x) => `<tr><td><b>${esc(x.name)}</b></td><td class="num">${x.picks}</td><td class="num">${x.cutPct}%</td><td class="num">${x.avgPlace ?? '-'}</td><td class="num hide-s">${x.wins || '-'}</td></tr>`).join('')}</tbody>
      </table></div><p class="st-note">${note}</p></div>
      <h2 class="st-h">Everybody has a guy</h2>
      <div class="card"><div class="st-list">${g.favourites.map((f) => `<div class="st-row">
          <div class="st-who">${face(f.key, f.name)}<div><div class="st-nm">${esc(f.golfer)}</div><div class="tiny muted">${esc(f.name)}</div></div></div>
          <div class="st-pair"><b>${f.picks}</b><span>${f.picks === 1 ? 'time' : 'times'}</span></div>
        </div>`).join('')}</div>
        <p class="st-note">The golfer each manager has drafted more than any other.</p>
      </div>`;
  }

  draw();
}

const shortMajor = (m) => ({ 'The Masters': 'Masters', 'PGA Championship': 'PGA', 'U.S. Open': 'U.S. Open', 'The Open': 'The Open', 'The Players': 'Players' }[m] || m);
const ratingBar = (n) => `<span class="st-bar" title="${n} of 100"><em><i style="width:${Math.max(3, Math.min(100, n))}%"></i></em><b>${n}</b></span>`;
const statCard = (face, name, line, label) => `<div class="card st-card">${face}<div><div class="tiny muted">${esc(label)}</div><div class="st-big">${esc(name)}</div><div class="tiny muted">${esc(line)}</div></div></div>`;

async function renderHistory() {
  const [{ winners }] = await Promise.all([api('GET', '/history'), loadIndex()]);
  // Majors are counted on their own, because that is the record the group actually argues about.
  const tally = (rows) => {
    const counts = {};
    rows.forEach((w) => String(w.winner || '').split('/').filter(Boolean).forEach((n) => (counts[n.replace('*', '')] = (counts[n.replace('*', '')] || 0) + 1)));
    return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const majorRows = winners.filter((w) => w.isMajor);
  const otherRows = winners.filter((w) => !w.isMajor);
  const ranked = tally(majorRows.length ? majorRows : winners);
  const rows = [...winners].reverse();
  const archived = index.drafts.filter((d) => d.status === 'final')
    .sort((a, b) => (b.year || 0) - (a.year || 0) || String(b.name).localeCompare(String(a.name)));
  // An old tournament read in from the spreadsheets has no draftId on its winners row, but it
  // does have a predictable id, so the row can still link through to it.
  const byId = new Set(index.drafts.map((d) => d.id));
  const histLink = (w) => {
    if (w.draftId && byId.has(w.draftId)) return w.draftId;
    const id = historyId(w.year, w.tournament);
    return byId.has(id) ? id : null;
  };
  app.innerHTML = `${recordsSwitch('history')}<div class="hero"><div><h1>Past Winners</h1><div class="meta"><span class="pill">${majorRows.length} ${majorRows.length === 1 ? 'major' : 'majors'}</span>${otherRows.length ? `<span class="pill">${otherRows.length} regular</span>` : ''}</div></div>${isAdmin() ? '<a class="btn sm" href="#/admin/winners">Edit</a>' : ''}</div>
    ${majorRows.length ? '<h2 class="st-h" style="margin-top:0">Major wins</h2>' : ''}
    <div class="wins" style="margin-bottom:${otherRows.length ? '14' : '18'}px">${ranked.map(([n, c]) => `<div class="card w"><b>${c}</b>${esc(n)}</div>`).join('')}</div>
    ${otherRows.length ? `<p class="tiny muted" style="margin:0 0 18px">Regular events: ${tally(otherRows).map(([n, c]) => `${esc(n)} ${c}`).join(', ')}.</p>` : ''}
    <div class="card"><div class="table-wrap"><table class="hist"><thead><tr><th>Year</th><th>Tournament</th><th>Winner</th><th class="c"><span class="lbl-lg">Draft pos</span><span class="lbl-sm">Pick</span></th><th class="hide-ph">Runner-up</th><th class="c hide-ph">Draft pos</th><th class="hide-ph">Side bet</th></tr></thead><tbody>
    ${rows.map((w) => { const link = histLink(w); return `<tr><td>${esc(w.year)}</td><td class="wrap">${link ? `<a href="#/d/${esc(link)}/leaderboard">${esc(w.tournament)}</a>` : esc(w.tournament)}${w.isMajor ? '' : ' <span class="tag-reg">Regular</span>'}</td><td>${w.winner ? `<a class="plain" href="#/m/${encodeURIComponent(personSlug(champName(w.winner)))}"><b>${esc(w.winner)}</b></a>` : ''}${w.runnerUp || w.sideBet ? `<span class="show-ph tiny muted">${[w.runnerUp ? `2nd ${esc(w.runnerUp)}` : '', w.sideBet ? `Side bet ${esc(w.sideBet)}` : ''].filter(Boolean).map((x) => `<span class="nw">${x}</span>`).join(' ')}</span>` : ''}</td><td class="c">${esc(w.winnerDraftPos ?? '-')}</td><td class="hide-ph">${esc(w.runnerUp || '-')}</td><td class="c hide-ph">${esc(w.runnerUpDraftPos ?? '-')}</td><td class="hide-ph">${esc(w.sideBet || '-')}</td></tr>`; }).join('')}
    </tbody></table></div></div>
    ${archived.length ? `<h2 style="margin-top:24px">Every tournament</h2><div class="card"><div class="table-wrap"><table><tbody>${archived.map((d) => `<tr><td><a href="#/d/${esc(d.id)}/leaderboard">${esc(d.name)}</a>${d.isMajor ? '' : ' <span class="tag-reg">Regular</span>'}</td><td class="num"><a class="btn sm" href="#/d/${esc(d.id)}/draft">Draft board</a></td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
}

// ---------- notifications and the account page ----------
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const onApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installedToHome = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

const keyBytes = (s) => {
  const raw = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

async function deviceSub() {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  } catch { return null; }
}

const NOTIFY_STEPS = `<div class="acc-steps">
    <div><b>iPhone and iPad</b><ol class="tight">
      <li>Open the app in Safari. It has to be Safari, not Chrome.</li>
      <li>Tap the share button, the square with the arrow coming out of it, then Add to Home Screen, then Add.</li>
      <li>Open the app from the new icon on your home screen, not from Safari.</li>
      <li>Come back here and switch on Notifications on this device, then tap Allow.</li>
      <li>Tapped Don't Allow by mistake? Open the iPhone Settings app, then Notifications, then Golf Draft, and turn on Allow Notifications.</li></ol></div>
    <div><b>Android</b><ol class="tight">
      <li>Open the app in Chrome.</li>
      <li>Tap the three dots at the top right, then Add to Home screen, then Install. Optional, but it opens faster.</li>
      <li>Switch on Notifications on this device here, then tap Allow.</li>
      <li>Blocked them by mistake? Press and hold the app icon, tap App info, then Notifications, and turn them on.</li></ol></div>
  </div>`;

// Shrink whatever came out of the camera roll to a small square before it ever leaves the
// phone: 320px, centre cropped, JPEG. A 4MB photo lands at around 25KB, which keeps the upload
// quick on a bad signal and the storage honest.
const AVATAR_PX = 320;
// Pick the picture, then place it. A face is rarely dead centre, so the crop is the person's to
// make rather than something the app guesses at.
function cropPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('No file chosen.'));
    if (!/^image\//.test(file.type)) return reject(new Error('That file is not an image.'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')); };
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) { URL.revokeObjectURL(url); return reject(new Error('That image could not be read.')); }
      openCropper(img, url, resolve, reject);
    };
    img.src = url;
  });
}

function openCropper(img, url, resolve, reject) {
  const d = $('#cropper');
  d.innerHTML = `<div class="grabber"></div>
    <div class="crop-head">
      <div><h3>Profile picture</h3><p class="tiny muted">Drag to move. ${matchMedia('(pointer: coarse)').matches ? 'Pinch or slide' : 'Scroll or slide'} to zoom.</p></div>
      <button class="crop-x" id="crX" aria-label="Close">&times;</button>
    </div>
    <div class="crop-stage" id="crStage">
      <canvas id="crCanvas"></canvas>
      <div class="crop-ring" aria-hidden="true"></div>
    </div>
    <div class="crop-zoom">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
      <input type="range" id="crZoom" min="1" max="${CROP_MAX_ZOOM}" step="0.01" value="1" aria-label="Zoom" />
    </div>
    <div class="crop-actions">
      <button class="btn" id="crCancel">Cancel</button>
      <button class="btn primary" id="crSave">Save</button>
    </div>`;

  const stage = $('#crStage');
  const canvas = $('#crCanvas');
  const ctx = canvas.getContext('2d');
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  let box = 0;
  let view = { scale: 1, x: 0, y: 0 };
  let done = false;

  const paint = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = box * dpr;
    canvas.height = box * dpr;
    canvas.style.width = `${box}px`;
    canvas.style.height = `${box}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box, box);
    const { sx, sy, side } = cropRect(view, iw, ih, box);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, side, side, 0, 0, box, box);
  };
  const apply = (next) => {
    view = cropClamp(next, iw, ih, box);
    $('#crZoom').value = String(view.scale / cropFit(iw, ih, box));
    paint();
  };
  const size = () => {
    const was = box;
    box = Math.round(Math.min(stage.clientWidth, stage.clientHeight));
    if (!box) return;
    // Keep where they were looking when the window changes shape.
    view = was ? cropClamp({ ...view, scale: view.scale * (box / was), x: view.x * (box / was), y: view.y * (box / was) }, iw, ih, box) : cropStart(iw, ih, box);
    apply(view);
  };

  // Dragging, and pinching with two fingers.
  const pts = new Map();
  let start = null;
  const centre = () => {
    const a = [...pts.values()];
    return { x: a.reduce((s, p) => s + p.x, 0) / a.length, y: a.reduce((s, p) => s + p.y, 0) / a.length };
  };
  const spread = () => {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    start = { view: { ...view }, c: centre(), d: pts.size > 1 ? spread() : 0 };
  };
  canvas.onpointermove = (e) => {
    if (!pts.has(e.pointerId)) return;
    e.preventDefault();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const c = centre();
    if (pts.size > 1 && start.d) {
      const k = spread() / start.d;
      apply({ scale: start.view.scale * k, x: start.view.x * k + (c.x - start.c.x), y: start.view.y * k + (c.y - start.c.y) });
    } else {
      apply({ ...view, x: start.view.x + (c.x - start.c.x), y: start.view.y + (c.y - start.c.y) });
    }
  };
  const lift = (e) => {
    pts.delete(e.pointerId);
    start = pts.size ? { view: { ...view }, c: centre(), d: pts.size > 1 ? spread() : 0 } : null;
  };
  canvas.onpointerup = lift;
  canvas.onpointercancel = lift;
  canvas.onwheel = (e) => {
    e.preventDefault();
    apply({ ...view, scale: view.scale * (e.deltaY < 0 ? 1.12 : 1 / 1.12) });
  };
  $('#crZoom').oninput = (e) => {
    const fit = cropFit(iw, ih, box);
    const k = (Number(e.target.value) * fit) / view.scale;
    apply({ scale: view.scale * k, x: view.x * k, y: view.y * k });
  };

  const finish = (value, err) => {
    if (done) return;
    done = true;
    window.removeEventListener('resize', size);
    URL.revokeObjectURL(url);
    d.close();
    lockPage(false);
    if (err) reject(err); else resolve(value);
  };
  $('#crCancel').onclick = () => finish(null);
  $('#crX').onclick = () => finish(null);
  d.oncancel = (e) => { e.preventDefault(); finish(null); };
  $('#crSave').onclick = () => {
    const out = document.createElement('canvas');
    out.width = AVATAR_PX;
    out.height = AVATAR_PX;
    const c = out.getContext('2d');
    c.imageSmoothingQuality = 'high';
    const { sx, sy, side } = cropRect(view, iw, ih, box);
    c.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_PX, AVATAR_PX);
    let data = out.toDataURL('image/jpeg', 0.82);
    if (data.length > 150 * 1024) data = out.toDataURL('image/jpeg', 0.65);
    finish(data);
  };

  d.showModal();
  lockPage(true);
  requestAnimationFrame(size);
  window.addEventListener('resize', size);
}

// The photo card, used both on Account and by the admin on the People page. `save` takes a data
// URL or null to remove, and resolves with the new avatar stamp.
function photoCard(el, { name, avatar, save, note, title = 'Photo', extra = null }) {
  const draw = () => {
    const url = avatarUrl(avatar);
    el.innerHTML = `<div class="pad photo-row">
      <span class="face xl" style="background:var(--bg-2);color:var(--muted)">${url ? faceImg(url) : esc(initials(name))}</span>
      <div class="photo-txt">
        <b>${esc(title)}</b>
        <div class="tiny muted">${note}</div>
        <div class="row" style="gap:8px;margin-top:10px">
          <button class="btn sm primary" data-pick>${url ? 'Change photo' : 'Add a photo'}</button>
          ${url ? '<button class="btn sm danger" data-drop>Remove</button>' : ''}
          ${extra ? extra.html : ''}
        </div>
        <div class="tiny bad" data-err hidden></div>
      </div>
      <input type="file" accept="image/*" hidden data-file />
    </div>`;
    const err = (msg) => { const e = $('[data-err]', el); e.textContent = msg; e.hidden = !msg; };
    const busy = (on, label) => { $$('button', el).forEach((b) => (b.disabled = on)); if (on) $('[data-pick]', el).textContent = label; };
    $('[data-pick]', el).onclick = () => $('[data-file]', el).click();
    $('[data-file]', el).onchange = async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      err('');
      try {
        const picture = await cropPhoto(file);
        if (!picture) return;                       // they backed out of the cropper
        busy(true, 'Uploading...');
        avatar = await save(picture);
        draw();
        toast('Photo saved.');
      } catch (ex) { busy(false); err(ex.message); }
    };
    if ($('[data-drop]', el)) $('[data-drop]', el).onclick = async () => {
      if (!await confirmBox('Remove your photo?', 'Your initials go back on the board instead.', 'Remove')) return;
      busy(true, 'Removing...');
      try { avatar = await save(null); draw(); toast('Photo removed.'); } catch (ex) { busy(false); err(ex.message); }
    };
    if (extra) extra.wire(el);
  };
  draw();
}

// Account is four folding sections; opening one closes the others. Preferences work without
// signing in, because they belong to this phone rather than to a manager.
const ACC_KEY = 'accOpen';
function accSection(key, icon, title, sub, body) {
  const open = sessionStorage.getItem(ACC_KEY) === key;
  return `<details class="card acc" name="acct" data-acc="${key}" ${open ? 'open' : ''}>
    <summary><span class="ic">${icon}</span><span class="acc-t"><b>${title}</b><span class="tiny muted">${sub}</span></span><span class="chev" aria-hidden="true">&rsaquo;</span></summary>
    <div class="acc-body">${body}</div></details>`;
}
function prefsBody() {
  return `<div class="acc-sub">Appearance</div>${themePickerHtml()}
    ${haptics.supported ? `<label class="switchrow acc-switch"><span><span class="st">Vibrate on tap</span><span class="sd">A small tick when you tap a button. On an iPhone it needs iOS 18 or later, with System Haptics on in Settings.</span></span>
      <input type="checkbox" role="switch" id="hapticsOn" ${haptics.on() ? 'checked' : ''} /></label>` : ''}`;
}
function wireAccount() {
  $$('details.acc').forEach((d) => d.addEventListener('toggle', () => {
    if (d.open) sessionStorage.setItem(ACC_KEY, d.dataset.acc);
    else if (sessionStorage.getItem(ACC_KEY) === d.dataset.acc) sessionStorage.removeItem(ACC_KEY);
  }));
  wireThemePicker(app);
  if ($('#hapticsOn')) $('#hapticsOn').onchange = (e) => { store.set('haptics', e.target.checked); haptics.refresh(); if (e.target.checked) haptics.buzz('success'); };
}

function renderAccount(draft) {
  const who = me(draft);
  if (!who) {
    app.innerHTML = `<div class="hero"><div><h1>Account</h1></div></div>
      <div class="stack acc-list">
        <div class="card pad stack">
          <div><b>You are not signed in on this device</b><div class="small muted" style="margin-top:4px">Sign in as your manager to change your photo and PIN and to set up notifications. Your PIN works for every tournament.</div></div>
          <div><button class="btn primary" id="acctLogin">Manager Login</button></div></div>
        ${accSection('notify', SHEET_ICON.bell, 'Notifications', 'How to turn them on', `<p class="small muted" style="margin:0 0 6px">Sign in first, then follow these steps.</p>${NOTIFY_STEPS}`)}
        ${accSection('prefs', SHEET_ICON.sliders, 'Preferences', 'Appearance' + (haptics.supported ? ' and vibration' : ''), prefsBody())}
      </div>`;
    $('#acctLogin').onclick = () => identify(draft).then(() => route());
    wireAccount();
    return;
  }

  let state = null;           // what the server knows: prefs, device count, whether this one is registered
  let sub = null;             // this browser's push subscription
  let busy = false;
  let loaded = false;

  const post = (body) => api('POST', `/draft/${draft.id}/push`, { managerId: who.managerId, pin: who.pin, endpoint: sub?.endpoint || null, ...body });
  const mgr = draft.managers.find((m) => m.id === who.managerId);

  app.innerHTML = `<div class="hero"><div><h1>Account</h1></div></div>
    <div class="stack acc-list">
      ${accSection('account', SHEET_ICON.account, 'Account', 'Your name and photo', `<div id="photoCard"></div>
        <div class="acc-row"><span><span class="st">Name</span><span class="sd">${esc(who.name)}</span></span><button class="btn sm" id="acctName">Change</button></div>
        <div class="acc-row"><span><span class="st">Not you?</span><span class="sd">Sign out here so someone else can sign in on this device.</span></span><button class="btn sm" id="acctSwitch">Sign out</button></div>`)}
      ${accSection('notify', SHEET_ICON.bell, 'Notifications', 'Alerts when you are on the clock', `<div id="notifCard">${skeleton(3)}</div><details class="acc-how"><summary>How to set them up on iPhone and Android</summary>${NOTIFY_STEPS}</details>`)}
      ${accSection('prefs', SHEET_ICON.sliders, 'Preferences', 'Appearance' + (haptics.supported ? ' and vibration' : ''), prefsBody())}
      ${accSection('security', SHEET_ICON.lock, 'Security', mgr?.hasPin === false ? 'No PIN set yet' : 'Your 4 digit PIN', `<div class="acc-row"><span><span class="st">PIN</span><span class="sd">Four digits, and it works for every tournament rather than just this one.</span></span><button class="btn sm" id="acctPin">${mgr?.hasPin === false ? 'Set PIN' : 'Change PIN'}</button></div>`)}
    </div>`;
  wireAccount();
  $('#acctPin').onclick = () => changePin(draft, who);
  $('#acctName').onclick = () => changeName(draft, who, mgr);
  $('#acctSwitch').onclick = async () => {
    if (!await confirmBox('Sign out?', 'You will need your PIN to sign back in on this device.', 'Sign out')) return;
    forgetMe(draft.id);
    store.del('meAvatar');
    route();
  };
  photoCard($('#photoCard'), {
    name: who.name,
    title: 'Profile photo',
    avatar: mgr?.avatar || null,
    note: 'Shows on the draft board and the standings, in every tournament you play.',
    save: async (image) => {
      const r = await api('POST', `/draft/${draft.id}/avatar`, image
        ? { managerId: who.managerId, pin: who.pin, image }
        : { managerId: who.managerId, pin: who.pin, remove: true });
      forget('/draft/');
      if (mgr) mgr.avatar = r.avatar;
      drawMeButton(draft);
      return r.avatar;
    },
  });

  function drawNotifs() {
    const card = $('#notifCard');
    if (!card) return;
    const head = `<p class="small muted" style="margin:0 0 4px">Sent to this device, even when the app is closed.</p>`;
    if (!state) { card.innerHTML = head + (loaded ? '<div class="notice">Notification settings could not be loaded. Check your connection and open this page again.</div>' : skeleton(3)); return; }

    let gate = '';
    if (!state.configured) gate = 'Notifications are not switched on for this app yet. The admin needs to add the keys on the server.';
    else if (!pushSupported()) gate = 'This browser cannot do notifications. On an iPhone, open the app in Safari and add it to your home screen.';
    else if (onApple() && !installedToHome()) gate = 'On an iPhone or iPad, notifications only work once the app is on your home screen. The steps are below. Add it, open the app from the new icon, then come back here.';
    else if (Notification.permission === 'denied') gate = 'Your phone is blocking notifications for this app. Open Settings, find the app, and allow notifications, then come back.';

    const on = !!state.thisDevice && !!sub;
    const rows = on
      ? state.kinds.map((k) => `<label class="switchrow">
          <span><span class="st">${esc(k.label)}</span><span class="sd">${esc(k.help)}</span></span>
          <input type="checkbox" role="switch" data-kind="${esc(k.key)}" ${state.prefs[k.key] ? 'checked' : ''} />
        </label>`).join('')
      : `<div class="pad tiny muted" style="padding-top:0">Turn that on and you can pick which alerts you want: ${state.kinds.map((k) => esc(k.label.toLowerCase())).join(', ')}.</div>`;

    card.innerHTML = head + (gate
      ? `<div class="pad"><div class="notice">${esc(gate)}</div></div>`
      : `<label class="switchrow">
          <span><span class="st">Notifications on this device</span><span class="sd">${on ? 'This device is set up.' : 'Tap to let the app send you alerts here.'}${state.devices > 1 ? ` You have ${state.devices} devices signed up.` : ''}</span></span>
          <input type="checkbox" role="switch" id="pushMain" ${on ? 'checked' : ''} ${busy ? 'disabled' : ''} />
        </label>
        ${rows}
        ${on ? `<div class="pad row" style="gap:10px"><button class="btn sm" id="pushTest">Send me a test</button><span class="tiny muted" id="pushNote"></span></div>` : ''}`);

    if ($('#pushMain')) $('#pushMain').onchange = (e) => (e.target.checked ? turnOn() : turnOff());
    $$('[data-kind]', card).forEach((b) => (b.onchange = () => savePrefs()));
    if ($('#pushTest')) $('#pushTest').onclick = () => guard(async () => {
      const r = await post({ action: 'test' });
      $('#pushNote').textContent = r.test?.sent ? 'Sent. It should arrive in a second.' : 'Nothing went out. Try turning notifications off and on again.';
    });
  }

  async function turnOn() {
    busy = true; drawNotifs();
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('You turned the request down. You can change that in your phone settings.');
      const reg = await navigator.serviceWorker.ready;
      sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(state.publicKey) });
      state = await post({ action: 'subscribe', subscription: sub.toJSON(), ua: navigator.userAgent });
      toast('Notifications are on for this device.');
    } catch (e) {
      toast(e.message || 'That did not work.');
      state = await post({ action: 'state' }).catch(() => state);
    }
    busy = false; drawNotifs();
  }

  async function turnOff() {
    busy = true; drawNotifs();
    try {
      const endpoint = sub?.endpoint;
      if (sub) { await sub.unsubscribe().catch(() => {}); }
      state = await api('POST', `/draft/${draft.id}/push`, { managerId: who.managerId, pin: who.pin, endpoint, action: 'unsubscribe' });
      sub = null;
      toast('Notifications are off for this device.');
    } catch (e) { toast(e.message); }
    busy = false; drawNotifs();
  }

  function savePrefs() {
    const prefs = {};
    $$('[data-kind]').forEach((b) => (prefs[b.dataset.kind] = b.checked));
    post({ action: 'prefs', prefs }).catch((e) => toast(e.message));
  }

  (async () => {
    sub = await deviceSub();
    try { state = await post({ action: 'state' }); } catch (e) { toast(e.message); }
    loaded = true;
    drawNotifs();
  })();
}

// ---------- admin ----------
function renderLogin() {
  app.innerHTML = `<div class="card pad" style="max-width:380px;margin:40px auto">
    <h2>Admin login</h2>
    <form id="login" class="stack"><label class="field">Password<input type="password" name="pw" autocomplete="current-password" required /></label><button class="btn primary">Log in</button></form></div>`;
  $('#login').onsubmit = (e) => {
    e.preventDefault();
    guard(async () => {
      const { token } = await api('POST', '/admin/login', { password: e.target.pw.value });
      store.set('adminToken', token);
      route();
    });
  };
}

// Admin only: is everyone ready for draft night, and who has been using the app.
// A ready-made text for someone who isn't set up yet, handed to the phone's share sheet so you
// can pick them in Messages. Falls back to copying it.
async function sendNudge(m, draft) {
  const first = m.name.split(' ')[0];
  const url = `${location.origin}/#/d/${draft.id}/draft`;
  const steps = m.pin.locked
    ? "Your PIN got locked after too many wrong tries. Tell me if you forgot it and I'll reset it, then sign in here"
    : !m.pin.hasPin
      ? 'Open this, tap Manager Login, pick your name and choose a 4-digit PIN. Then add it to your home screen so you get the alerts'
      : 'Open this and add it to your home screen, so you get a buzz when you are on the clock';
  const text = `${first}, the ${draft.name} draft is coming up. ${steps}: ${url}`;
  if (navigator.share) {
    try { await navigator.share({ text }); } catch (e) { if (e.name !== 'AbortError') throw e; }
    return;
  }
  await navigator.clipboard.writeText(text);
  toast(`Copied a text for ${first}. Paste it into Messages.`);
}

async function renderUsage() {
  app.innerHTML = `<div class="hero"><div><h1>Usage</h1><div class="meta" id="uMeta"></div></div>
    <div class="row"><a class="btn sm" href="#/admin">Back to admin</a></div></div>
    <div id="uBody">${skeleton(8)}</div>`;
  const draw = async () => {
    if (!$('#uBody')) return;
    const u = await api('GET', '/admin/usage');
    if (!$('#uBody')) return;
    if (!u.draft) { $('#uBody').outerHTML = '<div id="uBody" class="card pad muted">No tournaments yet.</div>'; return; }
    $('#uMeta').innerHTML = `<span class="pill">${esc(u.draft.name)}</span><span class="pill">${u.draft.picks} of ${u.draft.totalPicks} picks</span>`;

    // Only things that would actually stop someone drafting. Notifications are a nice to have,
    // so they get a count rather than a warning.
    const blockers = (m) => {
      const bits = [];
      if (m.pin.locked) bits.push('is locked out of his PIN');
      else if (!m.pin.hasPin) bits.push('has no PIN');
      if (!m.lastSeen) bits.push('has never opened the app');
      return bits;
    };
    const notReady = u.managers.filter((m) => blockers(m).length);
    const reachable = u.managers.filter((m) => m.devices).length;
    const bell = (m) => {
      if (!u.pushConfigured) return '<span class="muted">-</span>';
      if (!m.devices) return '<span class="muted">off</span>';
      const off = u.kinds.filter((k) => m.prefs && !m.prefs[k.key]);
      const label = `${m.devices} device${m.devices === 1 ? '' : 's'}`;
      return `<span class="pill good">${label}</span>${off.length ? `<div class="tiny muted">${esc(off.map((k) => k.label.toLowerCase()).join(', '))} off</div>` : ''}`;
    };
    const pinCell = (m) => (m.pin.locked
      ? '<span class="pill bad">locked</span>'
      : m.pin.hasPin
        ? `<span class="pill good">set</span>${m.pin.failed ? `<div class="tiny muted">${m.pin.failed} wrong ${m.pin.failed === 1 ? 'try' : 'tries'}</div>` : ''}`
        : '<span class="muted">not set</span>');
    const listCell = (m) => (m.watchlist
      ? `${m.watchlist} starred${m.autoDraft ? '<div class="tiny"><span class="pill good">auto draft on</span></div>' : ''}`
      : '<span class="muted">empty</span>');

    const brief = (m) => {
      const bits = [];
      if (u.pushConfigured) bits.push(m.devices ? `${m.devices} device${m.devices === 1 ? '' : 's'}` : 'no notifications');
      if (m.watchlist) bits.push(`${m.watchlist} starred${m.autoDraft ? ', auto draft on' : ''}`);
      return bits.join(' \u00b7 ');
    };
    const rows = u.managers.map((m) => `<tr class="${blockers(m).length ? 'warn-row' : ''}">
      <td class="mgr">${mgrDot({ managers: u.managers, order: u.managers.map((x) => x.id) }, m.id)}${esc(m.name)}<span class="show-sm tiny muted">${esc(brief(m))}</span></td>
      <td>${m.lastSeen ? `${esc(ago(new Date(m.lastSeen).toISOString()))}<div class="tiny muted"><span class="hide-sm">${new Date(m.lastSeen).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span><span class="show-sm">${m.visits} visit${m.visits === 1 ? '' : 's'}</span></div>` : '<span class="muted">never</span>'}</td>
      <td class="num hide-sm">${m.visits || '<span class="muted">0</span>'}</td>
      <td>${pinCell(m)}</td>
      <td class="hide-sm">${bell(m)}</td>
      <td class="hide-sm">${listCell(m)}</td>
      <td class="num hide-sm">${m.picks}</td></tr>`).join('');

    const reach = u.pushConfigured
      ? `<div class="small" style="margin-top:8px">${reachable} of ${u.managers.length} can be reached by notification.${reachable < u.managers.length ? ' The rest will need a text on draft night.' : ''}</div>`
      : '<div class="small" style="margin-top:8px">Notifications are not set up on the server yet.</div>';
    const chase = `<div class="notice">${notReady.length
      ? `<b>Worth chasing before draft night</b>${notReady.map((m) => `<div class="chase-row"><span>${esc(m.name)} ${esc(blockers(m).join(' and '))}.</span><button class="btn sm" data-nudge="${esc(m.id)}">${SHARE_ICON}Text</button></div>`).join('')}`
      : '<b>Everyone has a PIN and has opened the app.</b>'}${reach}</div>`;

    const others = u.others.length
      ? `<details class="card disclose"><summary><span class="d-title">Other people</span><span class="d-sum">${u.others.length}</span>
          <svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></summary>
        <p class="d-note">People who have used the app but are not in this tournament.</p>
        <div class="table-wrap"><table><thead><tr><th>Name</th><th>Last here</th><th class="num">Visits</th></tr></thead><tbody>
        ${u.others.map((o) => `<tr><td>${esc(o.name)}</td><td>${esc(ago(new Date(o.lastSeen).toISOString()))}</td><td class="num">${o.visits}</td></tr>`).join('')}
        </tbody></table></div></details>`
      : '';

    $('#uBody').outerHTML = `<div id="uBody" class="stack">
      ${chase}
      <section class="card"><div class="table-wrap"><table class="usage">
        <thead><tr><th>Manager</th><th>Last here</th><th class="num hide-sm">Visits</th><th>PIN</th><th class="hide-sm">Notifications</th><th class="hide-sm">Draft list</th><th class="num hide-sm">Picks</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
        <p class="tiny muted pad" style="padding-top:0">A visit is a stretch of use with at least half an hour since the last one. Nothing is recorded beyond these counters, and only you can see this page.</p>
      </section>
      ${others}</div>`;
    $$('#uBody [data-nudge]').forEach((b) => (b.onclick = () => guard(async () => {
      const m = u.managers.find((x) => x.id === b.dataset.nudge);
      await sendNudge(m, u.draft);
    })));
  };
  guard(draw);
  every(() => draw().catch(() => {}), 60_000);
}

async function renderAdminHome() {
  await loadIndex();
  app.innerHTML = `<div class="hero"><div><h1>Admin</h1></div><div class="row"><a class="btn" href="#/admin/usage">Usage</a><a class="btn" href="#/admin/winners">Edit past winners</a><a class="btn primary" href="#/admin/new">Create a new draft</a><button class="btn sm" id="logout">Log out</button></div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Tournament</th><th class="hide-ph">Status</th><th></th></tr></thead><tbody>
    ${index.drafts.filter((d) => !d.historical).map((d) => `<tr><td class="wrap"><b>${esc(d.name)}</b>${d.isMajor ? '' : ' <span class="tag-reg">Regular</span>'}${d.id === index.currentId ? ' <span class="pill good">Home page</span>' : ''}<span class="show-ph tiny muted">${statusLabel[d.status]}</span></td><td class="hide-ph">${statusLabel[d.status]}</td>
      <td class="num"><div class="btnrow">${d.id === index.currentId ? '' : `<button class="btn sm" data-current="${esc(d.id)}">Show on home page</button>`}<a class="btn sm primary" href="#/admin/${esc(d.id)}">Manage</a></div></td></tr>`).join('') || '<tr><td class="muted">No drafts yet.</td></tr>'}
    </tbody></table></div></div>
    ${index.drafts.some((d) => d.historical) ? `<details class="card disclose" style="margin-top:12px"><summary><span class="d-title">Imported history</span><span class="d-sum">${index.drafts.filter((d) => d.historical).length} tournaments</span>
      <svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></summary>
      <p class="d-note">Brought in from the old spreadsheets. They are kept out of the picker and off the home page.</p>
      <div class="table-wrap"><table><tbody>${index.drafts.filter((d) => d.historical)
        .sort((a, b) => (b.year || 0) - (a.year || 0) || String(a.name).localeCompare(String(b.name)))
        .map((d) => `<tr><td><a href="#/d/${esc(d.id)}/leaderboard">${esc(d.name)}</a></td><td class="num"><a class="btn sm" href="#/admin/${esc(d.id)}">Manage</a></td></tr>`).join('')}
      </tbody></table></div></details>` : ''}
    <div class="admin-grid" style="margin-top:16px">
      <section class="card" id="peopleCard"><div class="pad" style="padding-bottom:6px">
        <div class="row" style="justify-content:space-between;gap:10px"><h2 style="margin:0">Managers and PINs</h2><button class="btn sm primary" id="addPerson">Add someone</button></div>
        <p class="tiny muted" style="margin:4px 0 0">Everyone who has ever played, kept from one tournament to the next. A PIN and a photo belong to the person and work in every tournament. Too many wrong tries locks them out until you unlock them here.</p></div>
        <div id="peopleBody" class="loading" style="padding:24px 0">Loading...</div></section>
      <section class="card pad stack" id="prefsCard"><h2 style="margin:0">App settings</h2>
        <label class="switchrow"><span><span class="st">Swipe between tabs</span><span class="sd">On phones, swipe left or right to move between Draft, Standings, Cut and Field. Turning it off turns it off for everyone.</span></span>
          <input type="checkbox" role="switch" id="swipePref" ${swipeEnabled() ? 'checked' : ''} /></label></section>
      <section class="card pad stack" id="backupCard"><h2 style="margin:0">Backup</h2><div id="backupBody" class="muted small">Loading...</div></section>
      <section class="card pad stack" id="histCard"><h2 style="margin:0">Tournament history</h2>
        <p class="tiny muted" style="margin:0">The tournaments from the old spreadsheets, 2022 onwards. Importing one builds a full record: the draft board, every pick, every golfer's rounds and the final standings. They open from Past Winners and stay out of the picker at the top.</p>
        <div id="histBody" class="small muted">Checking...</div></section>
    </div>`;
  $('#logout').onclick = () => { store.del('adminToken'); route(); };
  $('#addPerson').onclick = () => addPersonBox();
  $('#swipePref').onchange = (e) => guard(async () => {
    const on = e.target.checked;
    try {
      const r = await api('POST', '/admin/prefs', { swipeTabs: on });
      index.prefs = r.prefs;
      toast(on ? 'Swiping between tabs is on' : 'Swiping between tabs is off for everyone');
    } catch (err) { e.target.checked = !on; throw err; }
  });
  $$('[data-current]').forEach((b) => (b.onclick = () => guard(async () => { await api('POST', '/admin/current', { id: b.dataset.current }); renderAdminHome(); })));
  drawPeople().catch((e) => { $('#peopleBody').outerHTML = `<div class="pad notice bad">${esc(e.message)}</div>`; });
  drawBackup().catch((e) => { $('#backupBody').innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
  drawHistory().catch((e) => { $('#histBody').innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
}

// The old spreadsheets, already read and checked, waiting to be brought in.
async function drawHistory() {
  const box = $('#histBody');
  if (!box) return;
  let hist;
  try {
    const res = await fetch('/history.json');
    if (!res.ok) throw new Error(`history.json is missing (${res.status})`);
    hist = await res.json();
  } catch (e) {
    box.innerHTML = `<div class="notice">No history file deployed, so there is nothing to import.</div>`;
    return;
  }
  const here = new Set(index.drafts.filter((d) => d.historical).map((d) => d.id));
  const rows = hist.map((h) => ({ h, id: historyId(h.year, h.tournament), done: here.has(historyId(h.year, h.tournament)) }));
  const left = rows.filter((r) => !r.done);
  box.innerHTML = `<div class="stack">
    <div>${rows.length - left.length} of ${rows.length} imported.</div>
    <div class="hist-list">${rows.map((r) => `<div class="hist-row ${r.done ? 'on' : ''}">
      <span>${esc(r.h.year)} ${esc(r.h.tournament.replace(/\.xlsx$/, ''))}</span>
      <span class="tiny muted">${r.h.managers.length} managers &middot; ${r.h.picks.length} picks</span>
      <span class="tiny">${r.done ? '<span class="pill good">in</span>' : ''}</span></div>`).join('')}</div>
    <div class="row" style="gap:8px">
      <button class="btn primary" id="histGo" ${left.length ? '' : 'disabled'}>${left.length ? `Import ${left.length}` : 'All imported'}</button>
      ${rows.length - left.length ? '<button class="btn sm" id="histAgain">Re-import all</button>' : ''}
      <span class="tiny muted" id="histProg"></span>
    </div></div>`;

  const run = (list, replace) => guard(async () => {
    const btns = $$('#histBody button');
    btns.forEach((b) => (b.disabled = true));
    let n = 0;
    for (const r of list) {
      $('#histProg').textContent = `${++n} of ${list.length}: ${r.h.year} ${r.h.tournament.replace(/\.xlsx$/, '')}`;
      await api('POST', '/admin/import-history', { tournament: r.h, replace });
    }
    toast(`${list.length} tournament${list.length === 1 ? '' : 's'} imported`);
    await loadIndex();
    drawHistory();
  });
  if ($('#histGo')) $('#histGo').onclick = () => run(left, false);
  if ($('#histAgain')) $('#histAgain').onclick = () => run(rows, true);
}

const ago = (iso) => {
  if (!iso) return 'never';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 86400 * 1.5) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
};

async function drawPeople() {
  const { people, maxTries } = await api('GET', '/admin/people');
  const status = (p) => (p.locked ? '<span class="pill bad">Locked</span>' : p.failed ? `<span class="pill">${p.failed} wrong ${p.failed === 1 ? 'try' : 'tries'}</span>` : '');
  const sub = (p) => [`${p.tournaments.length} ${p.tournaments.length === 1 ? 'tournament' : 'tournaments'}`, p.hasPin ? 'PIN set' : 'no PIN', p.setBy === 'manager' && p.updatedAt ? `changed own PIN ${ago(p.updatedAt)}` : ''].filter(Boolean).join(' · ');
  const face = (p) => (p.avatar
    ? `<span class="face md">${faceImg(avatarUrl(p.avatar))}</span>`
    : `<span class="face md" style="background:var(--bg-2);color:var(--muted)">${esc(initials(p.name))}</span>`);
  $('#peopleBody').outerHTML = `<div id="peopleBody"><div class="people-list">
    ${people.map((p) => `<div class="person ${p.locked ? 'locked' : ''}">
      ${face(p)}
      <div class="pinfo"><div class="row" style="gap:8px"><b>${esc(p.name)}</b>${status(p)}</div><div class="tiny muted">${esc(sub(p))}</div></div>
      <div class="pact">
        ${p.locked || p.failed ? `<button class="btn sm accent" data-unlock="${esc(p.name)}">Unlock</button>` : ''}
        <button class="btn sm" data-photo="${esc(p.name)}">Photo</button>
        <button class="btn sm" data-rename="${esc(p.name)}" title="Change this person's name and keep their history">Rename</button>
        <button class="btn sm" data-merge="${esc(p.name)}" title="Move this person's history onto another name">Merge</button>
        <button class="btn sm" data-setpin="${esc(p.name)}">${p.hasPin ? 'Reset PIN' : 'Set PIN'}</button>
        ${p.hasPin ? `<button class="btn sm danger" data-clearpin="${esc(p.name)}" title="Remove PIN">Clear</button>` : ''}
      </div></div>`).join('') || '<div class="person muted">No managers yet.</div>'}
    </div><p class="tiny muted" style="margin:0;padding:10px 16px 14px">Locks after ${maxTries} wrong tries in a row. A correct PIN resets the count.</p></div>`;
  $$('[data-unlock]').forEach((b) => (b.onclick = () => guard(async () => {
    await api('POST', '/admin/people', { name: b.dataset.unlock, action: 'unlock' });
    toast(`${b.dataset.unlock} is unlocked`);
    drawPeople();
  })));
  $$('[data-clearpin]').forEach((b) => (b.onclick = () => guard(async () => {
    if (!(await confirmBox(`Remove ${b.dataset.clearpin}'s PIN?`, 'Anyone could then pick for them until a new PIN is set. This applies to every tournament.', 'Remove PIN'))) return;
    await api('POST', '/admin/people', { name: b.dataset.clearpin, action: 'clear' });
    toast('PIN removed');
    drawPeople();
  })));
  $$('[data-setpin]').forEach((b) => (b.onclick = () => adminSetPin(b.dataset.setpin)));
  $$('[data-photo]').forEach((b) => (b.onclick = () => {
    const p = people.find((x) => x.name === b.dataset.photo);
    adminPhoto(p);
  }));
  $$('[data-merge]').forEach((b) => (b.onclick = () => mergeBox(b.dataset.merge, people)));
  $$('[data-rename]').forEach((b) => (b.onclick = () => renameBox(b.dataset.rename)));
}

// The same person under a new name. Everything they have done follows the person, not the
// spelling, so the history is rewritten rather than left behind under the old name.
function renameBox(from) {
  const m = $('#modal');
  let plan = null;
  const draw = () => {
    m.innerHTML = `<h3>Rename ${esc(from)}</h3>
      <p class="tiny muted" style="margin:0 0 12px">Their tournaments, winners list entries, PIN and photo all come with them. Nothing in the history is lost, it just reads the new name.</p>
      <label class="field">New name<input id="rnTo" maxlength="40" autocomplete="off" spellcheck="false" value="${esc(from)}" /></label>
      <div id="rnPlan" class="mg-plan">${plan ? planHtml(plan) : '<span class="muted">Type the new name to see what will change.</span>'}</div>
      <div class="notice bad" id="rnErr" hidden></div>
      <div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px">
        <button class="btn" id="rnCancel">Cancel</button>
        <button class="btn primary" id="rnGo" ${plan && !plan.taken && !plan.unchanged ? '' : 'disabled'}>Rename</button>
      </div>`;
    const input = $('#rnTo');
    $('#rnCancel').onclick = () => m.close();
    $('#rnGo').onclick = () => go();
    let t;
    input.oninput = () => { clearTimeout(t); t = setTimeout(preview, 350); };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(t); preview().then(() => { if (plan && !plan.taken && !plan.unchanged) go(); }); } };
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };
  const planHtml = (p) => {
    if (p.taken) return `<div class="notice bad" style="margin:0">${esc(p.takenName)} already goes by that name. Two people cannot share one, so use Merge if they are the same person.</div>`;
    if (p.unchanged) return '<span class="muted">That is the name they already have.</span>';
    const bits = [`<div><b>${p.tournaments.length}</b> tournament${p.tournaments.length === 1 ? '' : 's'} will read ${esc(p.to)}</div>`];
    if (p.winnerRows) bits.push(`<div><b>${p.winnerRows}</b> row${p.winnerRows === 1 ? '' : 's'} in the winners list</div>`);
    if (p.keepsPin) bits.push('<div>Their PIN still works, no need to set it again</div>');
    if (p.keepsPhoto) bits.push('<div>Their photo comes with them</div>');
    return bits.join('');
  };
  const preview = () => guard(async () => {
    const to = $('#rnTo').value.trim();
    if (!to) { plan = null; return redraw(); }
    const r = await api('POST', '/admin/rename-person', { from, to });
    plan = r.plan;
    redraw();
  });
  // Redraw without stealing the caret mid-typing.
  const redraw = () => {
    const input = $('#rnTo');
    const caret = input ? input.selectionStart : null;
    const val = input ? input.value : from;
    draw();
    const next = $('#rnTo');
    if (next) {
      next.value = val;
      if (caret !== null) next.setSelectionRange(caret, caret);
    }
  };
  const go = () => guard(async () => {
    const to = $('#rnTo').value.trim();
    if (!(await confirmBox(`Rename ${from} to ${to}?`, `Every tournament, winners row, PIN and photo moves across. ${esc(from)} will no longer appear anywhere.`, 'Rename'))) return;
    try {
      await api('POST', '/admin/rename-person', { from, to, apply: true });
    } catch (e) {
      $('#rnErr').textContent = e.message;
      $('#rnErr').hidden = false;
      return;
    }
    m.close();
    toast(`${from} is now ${to}`);
    await loadIndex();
    drawPeople();
  });
  draw();
  m.showModal();
}

// One person, two records. Names drift between the spreadsheets and the app, so this moves a
// whole history onto the name you want to keep.
function mergeBox(from, people) {
  const others = people.filter((p) => p.name !== from);
  const m = $('#modal');
  const draw = (plan, chosen) => {
    m.innerHTML = `<h3>Merge ${esc(from)}</h3>
      <p class="tiny muted" style="margin:0 0 12px">${esc(from)}'s tournaments, winners list entries, PIN and photo all move onto the name you pick, and ${esc(from)} disappears from this list. This cannot be undone from here, so take a backup first.</p>
      <label class="field">Move ${esc(from)} into<select id="mgInto"><option value="">Choose a name</option>${others.map((p) => `<option ${p.name === chosen ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <div id="mgPlan" class="mg-plan">${plan ? planHtml(plan) : '<span class="muted">Pick a name to see what would change.</span>'}</div>
      <div class="notice bad" id="mgErr" hidden></div>
      <div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px">
        <button class="btn" id="mgCancel">Cancel</button>
        <button class="btn primary" id="mgGo" ${plan && !plan.clashes?.length ? '' : 'disabled'}>Merge</button>
      </div>`;
    $('#mgCancel').onclick = () => m.close();
    $('#mgInto').onchange = () => preview();
    $('#mgGo').onclick = () => go();
  };
  const planHtml = (p) => {
    if (p.clashes?.length) {
      const list = p.clashes.slice(0, 3).map(esc).join(', ');
      const rest = p.clashes.length > 3 ? ` and ${p.clashes.length - 3} more` : '';
      return `<div class="notice bad" style="margin:0">Both names played ${p.clashes.length} of the same ${p.clashes.length === 1 ? 'tournament' : 'tournaments'} (${list}${rest}), so they cannot be the same person. Take one of them out of those tournaments first.</div>`;
    }
    const bits = [];
    bits.push(`<div><b>${p.tournaments.length}</b> tournament${p.tournaments.length === 1 ? '' : 's'} move to ${esc(p.into)}</div>`);
    if (p.winnerRows) bits.push(`<div><b>${p.winnerRows}</b> row${p.winnerRows === 1 ? '' : 's'} in the winners list</div>`);
    if (p.pinMoves) bits.push(`<div>${esc(p.from)}'s PIN becomes ${esc(p.into)}'s</div>`);
    if (p.pinKept) bits.push(`<div>${esc(p.into)} already has a PIN, so theirs is kept</div>`);
    if (p.photoMoves) bits.push(`<div>${esc(p.from)}'s photo moves across</div>`);
    return bits.join('') || '<span class="muted">Nothing recorded under that name.</span>';
  };
  const preview = () => guard(async () => {
    const into = $('#mgInto').value;
    if (!into) return draw(null, '');
    const r = await api('POST', '/admin/merge-people', { from, into });
    draw(r.plan, into);
  });
  const go = () => guard(async () => {
    const into = $('#mgInto').value;
    if (!(await confirmBox(`Merge ${from} into ${into}?`, `Everything under ${esc(from)} moves across and that name is gone for good.`, 'Merge'))) return;
    try {
      await api('POST', '/admin/merge-people', { from, into, apply: true });
    } catch (e) {
      $('#mgErr').textContent = e.message;
      $('#mgErr').hidden = false;
      return;
    }
    m.close();
    toast(`${from} merged into ${into}`);
    await loadIndex();
    drawPeople();
  });
  draw(null, '');
  m.showModal();
}

// Setting someone else's photo for them, for the ones who will never do it themselves.
function adminPhoto(p) {
  const m = $('#modal');
  m.innerHTML = `<h3>${esc(p.name)}'s photo</h3><div id="apBody"></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" id="apDone">Done</button></div>`;
  m.showModal();
  photoCard($('#apBody'), {
    name: p.name,
    avatar: p.avatar,
    note: 'Shown on the draft board and the standings, in every tournament they play.',
    save: async (image) => {
      const r = await api('POST', '/admin/people', image
        ? { name: p.name, action: 'avatar', image }
        : { name: p.name, action: 'avatarClear' });
      forget('/draft/');
      return r.avatar;
    },
  });
  $('#apDone').onclick = () => { m.close(); drawPeople(); };
  m.onclose = () => drawPeople();
}

function addPersonBox() {
  const m = $('#modal');
  m.innerHTML = `<h3>Add someone</h3>
    <p class="tiny muted" style="margin:0 0 10px">They go on the list straight away. Tick them into a tournament from that tournament's page when they play.</p>
    <form method="dialog" class="stack">
      <label class="field">Name<input name="name" autocomplete="off" required /></label>
      <div class="notice bad" id="apErr" hidden></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Add</button></div>
    </form>`;
  m.showModal();
  const form = $('form', m);
  form.onsubmit = async (e) => {
    if (e.submitter?.value !== 'ok') return m.close();
    e.preventDefault();
    const name = form.name.value.trim();
    if (!name) return;
    try { await api('POST', '/admin/people', { name, action: 'add' }); }
    catch (err) { $('#apErr').textContent = err.message; $('#apErr').hidden = false; return; }
    m.close();
    toast(`${name} added`);
    drawPeople();
  };
}

function adminSetPin(name) {
  const m = $('#modal');
  m.innerHTML = `<h3>New PIN for ${esc(name)}</h3>
    <p class="tiny muted" style="margin:0 0 10px">Works in every tournament and unlocks them if they were locked out.</p>
    <form method="dialog" class="stack">
      <label class="field">PIN<input name="pin" inputmode="numeric" maxlength="4" placeholder="4 digits" autocomplete="off" required /></label>
      <div class="notice bad" id="spErr" hidden></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Save</button></div>
    </form>`;
  m.showModal();
  const form = $('form', m);
  form.onsubmit = async (e) => {
    if (e.submitter?.value !== 'ok') return m.close();
    e.preventDefault();
    const pin = form.pin.value.trim();
    if (!/^\d{4}$/.test(pin)) { $('#spErr').textContent = 'PIN must be exactly 4 digits.'; $('#spErr').hidden = false; return; }
    try { await api('POST', '/admin/people', { name, action: 'set', pin }); }
    catch (err) { $('#spErr').textContent = err.message; $('#spErr').hidden = false; return; }
    m.close();
    toast(`${name}'s PIN is set`);
    drawPeople();
  };
}

async function drawBackup() {
  const st = await api('GET', '/admin/backup/status');
  const newest = Math.max(0, ...index.drafts.map((d) => +new Date(d.updatedAt || d.createdAt || 0)));
  const stale = !st.lastBackupAt || newest > +new Date(st.lastBackupAt);
  const last = st.snapshots[0];
  $('#backupBody').outerHTML = `<div id="backupBody" class="stack">
    <div class="${stale ? 'notice' : 'small muted'}">${st.lastBackupAt ? `Last backup: <b>${ago(st.lastBackupAt)}</b>.` : '<b>No backup yet.</b>'}${stale && st.lastBackupAt ? ' There are changes since then.' : ''}</div>
    <p class="small muted" style="margin:0">Downloads every tournament, past winner, name match, and manager PIN as one file. Save it somewhere safe, like Google Drive. A good time is right after you finalize a tournament.</p>
    <div class="row"><button class="btn primary" id="dlBackup">Download backup</button>
      <button class="btn" id="restoreBtn">Restore from a file</button><input type="file" id="restoreFile" accept=".json,application/json" hidden /></div>
    ${last ? `<div class="small muted" style="border-top:1px solid var(--line);padding-top:10px">Last restore: ${ago(last.at)}. The data from just before it was saved automatically.
      <div class="row" style="margin-top:8px"><button class="btn sm" id="undoRestore">Undo last restore</button><button class="btn sm" data-snap="${esc(last.id)}">Download that copy</button></div></div>` : ''}
  </div>`;
  $('#dlBackup').onclick = () => guard(async () => {
    const data = await api('GET', '/admin/backup');
    saveJson(data, `golf-draft-backup-${data.createdAt.slice(0, 10)}.json`);
    toast(`Backup downloaded: ${data.drafts.length} ${data.drafts.length === 1 ? 'tournament' : 'tournaments'}`);
    drawBackup();
  });
  $('#restoreBtn').onclick = () => $('#restoreFile').click();
  $('#restoreFile').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      let data;
      try { data = JSON.parse(r.result); } catch { return toast("That file isn't a backup (it's not valid JSON)."); }
      if (data?.app !== 'golf-draft' || !Array.isArray(data.drafts)) return toast("That file isn't a Fantasy Golf Draft backup.");
      restorePreview(data, f.name);
    };
    r.readAsText(f);
  };
  if ($('#undoRestore')) $('#undoRestore').onclick = () => guard(async () => {
    if (!(await confirmBox('Undo the last restore?', 'Puts everything back the way it was just before that restore. Anything changed since then will be replaced.', 'Undo restore'))) return;
    await api('POST', '/admin/restore/undo', {});
    toast('Restore undone');
    renderAdminHome();
  });
  $$('[data-snap]').forEach((b) => (b.onclick = () => guard(async () => {
    const data = await api('GET', `/admin/snapshot/${encodeURIComponent(b.dataset.snap)}`);
    saveJson(data, `golf-draft-before-restore-${data.createdAt.slice(0, 10)}.json`);
  })));
}

function saveJson(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function restorePreview(data, fileName) {
  const here = new Set(index.drafts.map((d) => d.id));
  const rows = data.drafts.map((d) => ({ name: d.name, exists: here.has(d.id), status: d.status }))
    .sort((a, b) => Number(a.exists) - Number(b.exists) || a.name.localeCompare(b.name));
  const newCount = rows.filter((r) => !r.exists).length;
  const extra = index.drafts.filter((d) => !data.drafts.some((x) => x.id === d.id));
  const m = $('#modal');
  m.classList.add('wide');
  m.onclose = () => m.classList.remove('wide');
  m.innerHTML = `<h3 style="margin:0">Restore from backup</h3>
    <p class="tiny muted" style="margin:4px 0 12px">${esc(fileName)} · made ${esc(new Date(data.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</p>
    <div class="restore-counts">
      <div><b>${data.drafts.length}</b><span>tournaments</span></div>
      <div><b>${Array.isArray(data.winners) ? data.winners.length : '-'}</b><span>past winners</span></div>
      <div><b>${Object.keys(data.people || {}).length}</b><span>manager PINs</span></div>
      <div><b>${Object.keys(data.aliases || {}).length}</b><span>name matches</span></div>
    </div>
    <div class="restore-list">${rows.map((r) => `<div><span>${esc(r.name)}</span>${r.exists ? '<span class="tiny muted">Already here</span>' : '<span class="pill good">New</span>'}</div>`).join('')}</div>
    <form method="dialog" class="stack" style="margin-top:14px">
      <label class="restore-mode"><input type="radio" name="mode" value="merge" checked /><div><b>Add what's missing</b> (recommended)<div class="tiny muted">${newCount ? `Brings back ${newCount} ${newCount === 1 ? 'tournament' : 'tournaments'}.` : 'Every tournament in the file is already here.'} Nothing already in the app is changed. Current PINs are kept.</div></div></label>
      <label class="restore-mode danger"><input type="radio" name="mode" value="replace" /><div><b>Replace everything</b><div class="tiny muted">Makes the app match this file exactly.${extra.length ? ` Removes ${extra.length} ${extra.length === 1 ? 'tournament' : 'tournaments'} not in the file: ${extra.map((d) => esc(d.name)).join(', ')}.` : ''} PINs go back to what they were when the backup was made.</div></div></label>
      <label class="field" id="typeWrap" hidden>Type REPLACE to confirm<input name="confirm" autocomplete="off" /></label>
      <p class="tiny muted" style="margin:0">Your current data is saved automatically first, so you can undo this.</p>
      <div class="notice bad" id="rsErr" hidden></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok" id="rsGo">Restore</button></div>
    </form>`;
  m.showModal();
  const form = $('form', m);
  form.onchange = () => {
    const replace = form.mode.value === 'replace';
    $('#typeWrap').hidden = !replace;
    $('#rsGo').className = `btn ${replace ? 'danger' : 'primary'}`;
  };
  form.onsubmit = async (e) => {
    if (e.submitter?.value !== 'ok') return m.close();
    e.preventDefault();
    const mode = form.mode.value;
    if (mode === 'replace' && form.confirm.value.trim().toUpperCase() !== 'REPLACE') {
      $('#rsErr').textContent = 'Type REPLACE to confirm.';
      $('#rsErr').hidden = false;
      return;
    }
    $('#rsGo').disabled = true;
    try {
      const r = await api('POST', '/admin/restore', { backup: data, mode });
      m.close();
      toast(mode === 'merge'
        ? (r.added.length ? `Restored ${r.added.length} ${r.added.length === 1 ? 'tournament' : 'tournaments'}` : 'Nothing was missing. Everything is already here.')
        : 'Restored. The app now matches the backup.', 4000);
      renderAdminHome();
    } catch (err) {
      $('#rsErr').textContent = err.message;
      $('#rsErr').hidden = false;
      $('#rsGo').disabled = false;
    }
  };
}

// The roster: everyone who has ever played, with a tick box for whether they are in this one.
// `playing` is the set of person keys currently in the draft, and each row carries the manager
// id when there is one so saving keeps their picks.
function rosterRows(people, playing) {
  if (!people.length) return '<p class="tiny muted" style="margin:0">Nobody on the list yet. Add someone below.</p>';
  return `<div class="roster">${people.map((p) => {
    const on = playing.has(p.key);
    const face = p.avatar
      ? `<span class="face sm">${faceImg(avatarUrl(p.avatar))}</span>`
      : `<span class="face sm" style="background:var(--bg-2);color:var(--muted)">${esc(initials(p.name))}</span>`;
    return `<label class="rrow ${on ? 'on' : ''}" data-key="${esc(p.key)}">
      <input type="checkbox" ${on ? 'checked' : ''} data-play="${esc(p.key)}" />
      ${face}
      <span class="rname">${esc(p.name)}<span class="tiny muted">${p.hasPin ? 'PIN set' : 'no PIN'}${p.locked ? ' · locked out' : ''}</span></span>
      <input class="rpin" name="rpin" placeholder="${p.hasPin ? 'PIN set' : 'PIN'}" inputmode="numeric" maxlength="4" value="" title="4 digits. Leave blank to keep their current PIN." />
    </label>`;
  }).join('')}</div>`;
}

function managerRows(list) {
  return list.map((m, i) => `<div class="mgr-row" data-i="${i}">
    <input name="mname" placeholder="Manager ${i + 1}" value="${esc(m.name || '')}" />
    <input name="mpin" placeholder="${m.hasPin ? 'PIN set' : 'PIN'}" inputmode="numeric" maxlength="4" value="" title="4 digits. Leave blank to keep their current PIN." />
    <button type="button" class="btn sm danger" data-rm="${i}" title="Remove">&times;</button></div>`).join('');
}

async function renderCreate() {
  const meta = await api('GET', '/meta');
  const year = new Date().getFullYear();
  let managers = Array.from({ length: 8 }, () => ({ name: '' }));
  const lastDraft = index.drafts[0] ? await api('GET', `/draft/${index.drafts[0].id}`).catch(() => null) : null;
  if (lastDraft) managers = lastDraft.managers.map((m) => ({ name: m.name, hasPin: m.hasPin }));
  app.innerHTML = `<div class="hero"><div><h1>Create a new draft</h1><p class="muted">${lastDraft ? `Managers are copied from ${esc(lastDraft.name)}. PINs follow each person, so leave them blank to keep their current one.` : ''}</p></div></div>
  <form id="create" class="admin-grid">
    <section class="card pad stack"><h2>Tournament</h2>
      <div class="grid-form">
        <label class="field">Year<input name="year" type="number" value="${year}" /></label>
        <label class="field">Tournament<select name="major" id="majorSel">
          <optgroup label="Majors">${meta.majors.filter((m) => MAJOR_TITLES.includes(m)).map((m) => `<option>${esc(m)}</option>`).join('')}</optgroup>
          <optgroup label="Other events">${meta.majors.filter((m) => !MAJOR_TITLES.includes(m)).map((m) => `<option>${esc(m)}</option>`).join('')}</optgroup>
        </select></label>
      </div>
      <label class="field">Display name (optional)<input name="name" placeholder="e.g. ${year} The Masters" /></label>
      <label class="check"><input type="checkbox" name="isMajor" id="majorFlag" checked /><span>Counts as a major<i>Ticked for the four majors. Untick it for a one-off, and Stats will keep it out of the major records.</i></span></label>
      <label class="field">ESPN leaderboard link<input name="eventInput" placeholder="https://www.espn.com/golf/leaderboard/_/tournamentId/..." /></label>
      <div class="row"><button type="button" class="btn sm" id="testLink">Test link</button><span class="small muted" id="testOut"></span></div>
      <p class="tiny muted">Open the tournament on espn.com/golf/leaderboard, then copy the address from your browser. You can add this later.</p>
    </section>
    <section class="card pad stack"><h2>Money</h2>
      <label class="field">Entry fee<input name="entryFee" value="$30" /></label>
      ${meta.defaults.payouts.map((p, i) => `<div class="grid-form"><label class="field">Place<input name="place${i}" value="${esc(p.place)}" /></label><label class="field">Prize<input name="prize${i}" value="${esc(p.prize)}" /></label></div>`).join('')}
      <div class="grid-form"><label class="field">Side bet entry<input name="sbEntry" placeholder="$10" /></label><label class="field">Side bet payout<input name="sbPayout" placeholder="$80" /></label></div>
    </section>
    <section class="card pad stack"><h2>Managers</h2>
      <p class="tiny muted">Tick whoever is playing this one. 6 to 9 is typical. A PIN belongs to the person, so leave it blank to keep theirs.</p>
      <div id="mgrs">${skeleton(4)}</div>
      <div class="row" style="gap:8px"><input id="newMgr" placeholder="Add someone new" autocomplete="off" style="flex:1;min-width:0" /><button type="button" class="btn sm" id="addMgr">Add</button></div>
      <span class="tiny muted" id="mgrCount"></span>
    </section>
    <section class="card pad stack"><h2>Format</h2>
      <div class="grid-form">
        <label class="field">Rounds drafted<input name="rounds" type="number" min="2" max="15" value="10" /></label>
        <label class="field">Golfers who play<input name="starters" type="number" min="1" value="8" /></label>
        <label class="field">Scores that count<input name="counting" type="number" min="1" value="6" /></label>
        <label class="field">Missed round score<input name="penalty" type="number" value="80" /></label>
        <label class="field">Course par (auto if blank)<input name="par" type="number" placeholder="auto" /></label>
        <label class="field">Cut: top<input name="cutTop" type="number" min="1" value="65" /></label>
        <label class="field" style="justify-content:flex-end"><span class="row" style="gap:6px"><input name="cutTies" type="checkbox" checked /> and ties</span></label>
        <label class="field cut-switch" style="justify-content:flex-end"><span class="row" style="gap:6px"><input name="hasCut" type="checkbox" checked /> This event has a cut</span></label>
      </div>
      <p class="tiny muted" style="margin:6px 0 0">Untick that for a limited field event where everyone plays all four rounds. The Cut tab disappears and nobody is treated as missing the weekend.</p>
      <button class="btn primary" style="justify-content:center">Create draft</button>
    </section>
  </form>`;
  // Everyone on the list, with last time's line-up ticked to start with.
  let roster = [];
  const playing = new Set(managers.map((m) => personSlug(m.name)).filter(Boolean));
  const countRoster = () => { $('#mgrCount').textContent = `${$$('#mgrs [data-play]:checked').length} playing this one`; };
  const drawM = async () => {
    roster = (await api('GET', '/admin/people')).people;
    $('#mgrs').innerHTML = rosterRows(roster, playing);
    $$('#mgrs [data-play]').forEach((cb) => (cb.onchange = () => {
      cb.closest('.rrow').classList.toggle('on', cb.checked);
      if (cb.checked) playing.add(cb.dataset.play); else playing.delete(cb.dataset.play);
      countRoster();
    }));
    countRoster();
  };
  const syncM = () => {
    managers = $$('#mgrs .rrow').filter((r) => $('[data-play]', r).checked)
      .map((r) => ({ name: roster.find((x) => x.key === r.dataset.key).name, pin: $('.rpin', r).value.trim() }));
  };
  drawM().catch((e) => { $('#mgrs').innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
  $('#addMgr').onclick = () => guard(async () => {
    const name = $('#newMgr').value.trim();
    if (!name) return;
    await api('POST', '/admin/people', { name, action: 'add' });
    playing.add(personSlug(name));
    $('#newMgr').value = '';
    await drawM();
  });
  // The tick follows the tournament you pick, right up until you set it yourself.
  let majorTouched = false;
  $('#majorFlag').onchange = () => { majorTouched = true; };
  $('#majorSel').onchange = (e) => { if (!majorTouched) $('#majorFlag').checked = MAJOR_TITLES.includes(e.target.value); };
  $('#testLink').onclick = () => guard(async () => {
    $('#testOut').textContent = 'Checking...';
    const r = await api('GET', `/admin/espn-test?event=${encodeURIComponent($('[name=eventInput]').value)}`).catch((e) => ({ error: e.message }));
    $('#testOut').textContent = r.error ? r.error : `Found "${r.event.name}" with ${r.golferCount} golfers (${r.event.state === 'pre' ? 'not started' : r.event.state === 'in' ? 'in progress' : 'finished'}).`;
  });
  $('#create').onsubmit = (e) => {
    e.preventDefault();
    syncM();
    const f = e.target;
    guard(async () => {
      const d = await api('POST', '/admin/drafts', {
        year: f.year.value, major: f.major.value, isMajor: f.isMajor.checked, name: f.name.value || `${f.year.value} ${f.major.value}`, eventInput: f.eventInput.value,
        entryFee: f.entryFee.value, payouts: [0, 1, 2].map((i) => ({ place: f[`place${i}`].value, prize: f[`prize${i}`].value })),
        sideBet: { entry: f.sbEntry.value, payout: f.sbPayout.value },
        settings: { rounds: f.rounds.value, starters: f.starters.value, counting: f.counting.value, penalty: f.penalty.value, par: f.par.value, hasCut: f.hasCut.checked, cut: { top: f.cutTop.value, ties: f.cutTies.checked } },
        managers: managers.filter((m) => m.name.trim()),
      });
      toast('Draft created');
      await loadIndex();
      go(`#/admin/${d.id}`);
    });
  };
}

// Entry fees: a tick per manager, what's in the pot, and what it pays.
const feeNumber = (v) => { const n = parseFloat(String(v || '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : 0; };
const money = (n) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
function feesCard(d) {
  const paid = d.paid || {};
  const fee = feeNumber(d.entryFee);
  const n = d.managers.filter((m) => paid[m.id]).length;
  const pays = (d.payouts || []).filter((p) => p.place || p.prize);
  return `<section class="card pad stack fees"><h2>Entry fees</h2>
      <div class="fee-sum"><div><b>${n} of ${d.managers.length}</b><span>paid</span></div>${fee ? `<div><b>${money(fee * n)}</b><span>of ${money(fee * d.managers.length)} in</span></div>` : ''}${pays.length ? `<div class="fee-pays">${pays.map((p) => `<span>${esc(p.place)} <b>${esc(p.prize)}</b></span>`).join('')}</div>` : ''}</div>
      <div class="fee-list">${d.order.map((id) => {
        const m = d.managers.find((x) => x.id === id);
        return `<label class="fee-row ${paid[id] ? 'is-paid' : ''}">${mgrFace(d, id, 'sm')}<span class="fee-nm">${esc(m.name)}${paid[id] ? `<span class="tiny muted">Paid ${new Date(paid[id]).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>` : ''}</span><input type="checkbox" role="switch" data-paid="${esc(id)}" ${paid[id] ? 'checked' : ''} /></label>`;
      }).join('')}</div>
      <p class="tiny muted" style="margin:0">Everyone sees how many have paid on the Rules page, not who.</p>
    </section>`;
}

async function renderManage(id) {
  let d = await api('GET', `/admin/draft/${id}`);
  const refresh = async () => { d = await api('GET', `/admin/draft/${id}`); draw(); };
  const act = (path, body, msg) => guard(async () => { d = await api('POST', `/admin/draft/${id}/${path}`, body); if (msg) toast(msg); draw(); });

  function draw() {
    const locked = d.picks.length > 0;
    const deepest = d.picks.length ? Math.max(...d.picks.map((p) => p.round)) : 0;
    const pickedNames = [...new Set(d.picks.map((p) => p.name))].sort();
    const ov = d.overrides || {};
    const noSalary = d.field.filter((f) => !f.salary);
    const pairSelect = (item, pool) => {
      const sugg = item.suggestions || [];
      const rest = pool.filter((f) => !sugg.some((x) => x.key === f.key)).sort((x, y) => x.name.localeCompare(y.name));
      return `<select class="pairSel"><option value="">Choose golfer...</option>${sugg.length ? `<optgroup label="Closest matches">${sugg.map((x) => `<option value="${esc(x.key)}">${esc(x.name)}</option>`).join('')}</optgroup>` : ''}<optgroup label="Everyone else">${rest.map((x) => `<option value="${esc(x.key)}">${esc(x.name)}</option>`).join('')}</optgroup></select>`;
    };
    const unmatched = d.dkStatus?.unmatched || [];
    const unmatchedHtml = unmatched.length && d.fieldSource !== 'dk'
      ? `<div class="pair-box"><div class="small"><b>${unmatched.length} DraftKings name${unmatched.length === 1 ? '' : 's'} didn't match.</b> Pick the golfer for each, or mark as not in the field. Pairings are remembered for future tournaments.</div>
        ${unmatched.map((u) => `<div class="pair-row" data-from="${esc(u.name)}"><div><b>${esc(u.name)}</b> <span class="muted tiny">${fmtSalary(u.salary)}</span></div>${pairSelect(u, noSalary)}<div class="row" style="gap:6px"><button class="btn sm primary" data-act="pair">Pair</button><button class="btn sm" data-act="ignore">Not in field</button></div></div>`).join('')}</div>`
      : '';
    const autos = d.field.filter((f) => f.dkName);
    const autoHtml = autos.length
      ? `<details><summary class="small">${autos.length} name${autos.length === 1 ? ' was' : 's were'} matched automatically. Check ${autos.length === 1 ? 'it' : 'them'}</summary><div class="table-wrap"><table class="small"><thead><tr><th>DraftKings</th><th>ESPN</th><th class="num">Salary</th></tr></thead><tbody>${autos.map((f) => `<tr><td>${esc(f.dkName)}</td><td>${esc(f.name)}</td><td class="num">${fmtSalary(f.salary)}</td></tr>`).join('')}</tbody></table></div></details>`
      : '';
    const issues = d.linkIssues || [];
    const espnPool = d.field.filter((f) => f.espnId && !d.picks.some((p) => p.key === f.key));
    const linkHtml = issues.length
      ? `<div class="pair-box bad"><div class="small"><b>${issues.length} drafted golfer${issues.length === 1 ? '' : 's'} not found on ESPN.</b> They won't score until paired.</div>
        ${issues.map((u) => `<div class="pair-row" data-from="${esc(u.name)}"><div><b>${esc(u.name)}</b> <span class="muted tiny">pick #${u.n}</span></div>${pairSelect(u, espnPool)}<div class="row" style="gap:6px"><button class="btn sm primary" data-act="pair">Pair</button></div></div>`).join('')}</div>`
      : '';
    const fieldWarning = (d.status === 'drafting' || d.status === 'live') && d.fieldSource !== 'espn'
      ? `<div class="notice bad">Scores come from ESPN, and this draft isn't linked yet. Add the ESPN link and click <b>Link to ESPN</b> before the first tee time.</div>`
      : '';
    app.innerHTML = `<div class="hero"><div><h1>${esc(d.name)}</h1><div class="meta"><span class="pill ${d.status === 'drafting' ? 'live' : ''}">${statusLabel[d.status]}</span><span class="pill">${d.picks.length}/${d.totalPicks} picks</span><span class="pill">${d.field.length} golfers in field</span></div></div>
      <div class="row"><a class="btn" href="#/d/${esc(id)}/draft">Draft room</a><a class="btn" href="#/d/${esc(id)}/leaderboard">Leaderboard</a><a class="btn sm" href="#/admin">All drafts</a></div></div>

    <div class="admin-grid">
      <section class="card pad stack"><h2>1. Steps</h2>
        <ol class="small" style="padding-left:1.2em;margin:0">
          <li>Managers and PINs look right</li><li>Set the draft order</li><li>Load the field once ESPN posts it (usually early tournament week)</li><li>Start the draft</li><li>After Sunday, finalize the tournament</li></ol>
        <div class="row">
          ${d.status === 'setup' ? `<button class="btn primary" id="start">Start draft</button>` : ''}
          ${d.status === 'drafting' ? `<button class="btn" id="pause">Pause (back to setup)</button><button class="btn" id="undo" ${d.picks.length ? '' : 'disabled'}>Undo last pick</button>` : ''}
          ${d.status === 'live' ? `<button class="btn" id="reopen">Reopen draft</button>` : ''}
          ${d.status === 'final' ? `<button class="btn" id="unfinal">Reopen tournament</button>` : ''}
        </div>
        ${d.status === 'live' || d.status === 'final' ? `<div class="stack"><h3>Finalize</h3><p class="small muted">Freezes the final scores and records the winner, runner-up, and side bet on Past Winners. Do this after the final round is official.</p>
          <label class="field">Side bet winner<select id="sbw"><option value="">Automatic (use the leader)</option>${d.managers.map((m) => `<option ${d.final?.sideBetWinner === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
          <button class="btn accent" id="finalize">${d.status === 'final' ? 'Re-finalize with latest scores' : 'Finalize tournament'}</button></div>` : ''}
        <button class="btn sm danger" id="del">Delete this draft</button>
      </section>

      <section class="card pad stack"><h2>2. Managers and PINs</h2>
        <p class="tiny muted">Everyone who has ever played is on this list. Tick the ones playing this week. Leave a PIN blank to keep the current one. A PIN typed here changes it for that person in every tournament.${locked ? ' Taking someone out now would throw their picks away, so it asks first.' : ''}</p>
        <div id="mgrs">${skeleton(4)}</div>
        <div class="row" style="gap:8px"><input id="newMgr" placeholder="Add someone new" autocomplete="off" style="flex:1;min-width:0" /><button class="btn sm" id="addMgr">Add</button></div>
        <div class="row"><button class="btn sm primary" id="saveMgrs">Save managers</button><span class="tiny muted" id="mgrCount"></span></div>
      </section>

      <section class="card pad stack"><h2>3. Draft order</h2>
        <ul class="order-list" id="orderList"></ul>
        <p class="tiny muted" id="orderNote"></p>
        ${locked ? '<p class="tiny muted">Locked because picks have been made.</p>' : `<div class="row"><button class="btn primary" id="rand">Randomize order</button><button class="btn" id="saveOrder">Save this order</button></div>
        <p class="tiny muted">Whichever you use, the managers see how the order was decided on their Draft tab.</p>`}
      </section>

      <section class="card pad stack field-card"><h2>4. Field</h2>
        ${fieldWarning}
        <div class="src-grid">
          <div class="src ${d.sources?.espn ? 'on' : ''}"><b>ESPN</b><span>${d.sources?.espn ? `${d.sources.espn} golfers` : 'Not loaded'}</span></div>
          <div class="src ${d.dkStatus ? 'on' : ''}"><b>DraftKings</b><span>${d.dkStatus ? `${d.dkStatus.matched} of ${d.dkStatus.total} matched${d.dkStatus.ignoredCount ? `, ${d.dkStatus.ignoredCount} not in field` : ''}` : 'No file'}</span></div>
          <div class="src ${d.sources?.paste ? 'on' : ''}"><b>Pasted</b><span>${d.sources?.paste ? `${d.sources.paste} names` : 'None'}</span></div>
        </div>
        <p class="tiny muted">Draft list: ${d.field.length} golfers from ${({ espn: 'ESPN', dk: 'DraftKings', paste: 'pasted names', none: 'nothing yet' })[d.fieldSource || (d.field.length ? 'espn' : 'none')]}${d.dkStatus ? ', sorted by DraftKings salary' : ''}. Scores always come from ESPN.</p>

        <h3>ESPN (field, tee times, scoring)</h3>
        <label class="field">ESPN leaderboard link or tournament ID<input id="eventInput" value="${esc(d.eventInput || '')}" placeholder="https://www.espn.com/golf/leaderboard/_/tournamentId/..." /></label>
        <div class="row"><button class="btn sm" id="saveLink">Save link</button><button class="btn primary sm" id="loadEspn">${d.fieldSource === 'dk' || d.fieldSource === 'paste' ? 'Link to ESPN' : d.sources?.espn ? 'Refresh from ESPN' : 'Load field from ESPN'}</button></div>

        <h3>DraftKings salaries (sort order)</h3>
        ${d.dkStatus ? `<div class="row small"><span class="grow">${esc(d.dkStatus.fileName)} <span class="muted">uploaded ${new Date(d.dkStatus.uploadedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></span><button class="btn sm danger" id="dkClear">Remove</button></div>` : ''}
        <label class="btn sm ${d.dkStatus ? '' : 'primary'} file-btn">${d.dkStatus ? 'Upload a new file' : 'Upload DraftKings salary CSV'}<input type="file" id="dkFile" accept=".csv,text/csv" hidden /></label>
        <label class="row small" style="gap:8px"><input type="checkbox" id="showSal" ${d.showSalaries !== false ? 'checked' : ''} /> Show salaries in the Draft Room</label>
        <p class="tiny muted">On DraftKings, open a golf contest for this tournament and choose Export to CSV (DKSalaries.csv).</p>
        ${unmatchedHtml}
        ${autoHtml}
        ${linkHtml}

        <details><summary class="small">Paste names instead (one per line)</summary>
          <textarea id="names" rows="6" style="width:100%;margin-top:8px" placeholder="Scottie Scheffler&#10;Rory McIlroy"></textarea>
          <div class="row"><button class="btn sm" id="pasteReplace">Replace pasted list</button><button class="btn sm" id="pasteAppend">Add to pasted list</button>${d.sources?.paste ? '<button class="btn sm danger" id="pasteClear">Clear pasted list</button>' : ''}</div>
          <p class="tiny muted">A pasted list is only used when there's no ESPN field.</p></details>
        <details id="aliasBox"><summary class="small">Saved name pairings</summary><div id="aliasList" class="small muted" style="margin-top:8px">Loading...</div></details>
        <p class="tiny muted">${d.fieldLoadedAt ? `Last changed ${new Date(d.fieldLoadedAt).toLocaleString()}.` : ''} Drafted golfers are always kept.</p>
      </section>

      <section class="card pad stack"><h2>Format</h2>
        <p class="tiny muted" style="margin:0">How the game is scored. These can be changed at any time, including after the draft, and the standings are worked out again from the picks as they already stand.${deepest ? ` Rounds drafted cannot go below ${deepest}: that round is already on the board.` : ''}</p>
        <form id="format" class="stack">
          <div class="grid-form">
            <label class="field">Rounds drafted<input name="rounds" type="number" min="${deepest || 1}" value="${d.settings.rounds}" /></label>
            <label class="field">Golfers who play<input name="starters" type="number" min="1" value="${d.settings.starters}" /></label>
            <label class="field">Scores that count<input name="counting" type="number" min="1" value="${d.settings.counting}" /></label>
            <label class="field">Missed round score<input name="penalty" type="number" value="${d.settings.penalty}" /></label>
            <label class="field">Course par (auto if blank)<input name="par" type="number" value="${d.settings.par || ''}" placeholder="auto" /></label>
            <label class="field">Cut: top<input name="cutTop" type="number" min="1" value="${d.settings.cut?.top ?? 65}" /></label>
            <label class="field" style="justify-content:flex-end"><span class="row" style="gap:6px"><input name="cutTies" type="checkbox" ${d.settings.cut?.ties !== false ? 'checked' : ''} /> and ties</span></label>
            <label class="field cut-switch" style="justify-content:flex-end"><span class="row" style="gap:6px"><input name="hasCut" type="checkbox" ${d.settings.hasCut === false ? '' : 'checked'} /> This event has a cut</span></label>
          </div>
          <p class="tiny muted" style="margin:0">Untick that for a limited field event where everyone plays all four rounds. The Cut tab disappears and nobody is treated as missing the weekend.</p>
          <div class="row"><button class="btn sm primary">Save format</button></div>
        </form>
      </section>

      <section class="card pad stack"><h2>Notifications</h2>
        <p class="tiny muted">Who can be reached on draft night. A manager signs their own phone up from Account on the More menu, and it has to be on their home screen first if they are on an iPhone.</p>
        <div id="pushAdmin" class="small muted">Loading...</div>
      </section>

      ${feesCard(d)}

      <section class="card pad stack"><h2>Edit picks</h2>
        <p class="tiny muted">Put any golfer into a team's pick for the whole tournament, or swap two drafted golfers between teams.${d.status === 'final' ? ' This tournament is finalized, so click <b>Re-finalize</b> after editing to update the saved results.' : ''}</p>
        ${d.picks.length ? `<div class="stack" id="editPicks">
          <div class="grid-form">
            <label class="field">Manager<select id="epMgr">${d.order.map((mid) => `<option value="${esc(mid)}">${esc(mgrName(d, mid))}</option>`).join('')}</select></label>
            <label class="field">Pick<select id="epPick"></select></label>
          </div>
          <label class="field">New golfer<input id="epSearch" type="search" placeholder="Search the field" autocomplete="off" /></label>
          <select id="epGolfer" size="6" style="width:100%"></select>
          <div class="row"><button class="btn primary sm" id="epGo">Replace pick</button></div>
        </div>` : '<p class="small muted">No picks yet.</p>'}
        ${(d.pickLog || []).length ? `<details><summary class="small">Pick changes (${d.pickLog.length})</summary><ul class="small" style="padding-left:1.1em;margin:8px 0 0">${d.pickLog.map((l) => `<li>${esc(l.text)} <span class="muted tiny">${new Date(l.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></li>`).join('')}</ul></details>` : ''}
      </section>

      <section class="card pad stack"><h2>Fix a golfer's score</h2>
        <p class="tiny muted">Only needed if ESPN is wrong or late. Example: a withdrawal before the first tee shot that ESPN hasn't posted yet.</p>
        <form id="ovForm" class="stack">
          <label class="field">Golfer<select name="name">${pickedNames.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>
          <div class="grid-form"><label class="field">Status<select name="status"><option value="">Use ESPN</option><option value="active">Active</option><option value="cut">CUT</option><option value="wd">WD</option><option value="dq">DQ</option></select></label>
          <label class="field">Teed off?<select name="started"><option value="">Use ESPN</option><option value="false">No (subs allowed)</option><option value="true">Yes</option></select></label></div>
          <div class="grid-form">${[1, 2, 3, 4].map((r) => `<label class="field">R${r}<input name="r${r}" type="number" placeholder="ESPN" /></label>`).join('')}</div>
          <div class="row"><button class="btn primary sm">Save fix</button></div>
        </form>
        ${Object.keys(ov).length ? `<div class="table-wrap"><table><tbody>${Object.entries(ov).map(([k, o]) => { const nm = d.picks.find((p) => p.key === k)?.name || k; return `<tr><td>${esc(nm)}</td><td class="small">${[o.status && o.status.toUpperCase(), o.started === false ? 'not started' : o.started ? 'started' : '', (o.rounds || []).some((x) => x) ? `rounds ${(o.rounds || []).map((x) => x || '-').join('/')}` : ''].filter(Boolean).join(', ')}</td><td class="num"><button class="btn sm" data-clear="${esc(nm)}">Clear</button></td></tr>`; }).join('')}</tbody></table></div>` : ''}
      </section>

      <section class="card pad stack"><h2>Details</h2>
        <form id="details" class="stack">
          <div class="grid-form"><label class="field">Name<input name="name" value="${esc(d.name)}" /></label><label class="field">Year<input name="year" type="number" value="${esc(d.year)}" /></label><label class="field">Entry fee<input name="entryFee" value="${esc(d.entryFee || '')}" /></label></div>
          ${(d.payouts || []).map((p, i) => `<div class="grid-form"><label class="field">Place<input name="place${i}" value="${esc(p.place)}" /></label><label class="field">Prize<input name="prize${i}" value="${esc(p.prize)}" /></label></div>`).join('')}
          <div class="grid-form"><label class="field">Side bet entry<input name="sbEntry" value="${esc(d.sideBet?.entry || '')}" /></label><label class="field">Side bet payout<input name="sbPayout" value="${esc(d.sideBet?.payout || '')}" /></label></div>
          <label class="check"><input type="checkbox" name="isMajor" ${d.isMajor ? 'checked' : ''} /><span>Counts as a major<i>Stats open on the majors, and Past Winners counts them separately. The four majors are ticked for you; tick or untick this when a one-off should or should not count.</i></span></label>
          <button class="btn sm primary">Save details</button>
        </form>
      </section>
    </div>`;
    bind();
  }

  function bind() {
    const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };
    $$('[data-paid]').forEach((b) => (b.onchange = () => act('paid', { managerId: b.dataset.paid, paid: b.checked })));
    on('#start', () => act('status', { status: 'drafting' }, 'Draft is open'));
    on('#pause', () => act('status', { status: 'setup' }, 'Draft paused'));
    on('#reopen', () => act('status', { status: 'drafting' }, 'Draft reopened'));
    on('#unfinal', () => act('status', { status: 'live' }, 'Tournament reopened'));
    on('#undo', async () => { if (await confirmBox('Undo last pick?', 'The most recent pick will be removed.', 'Undo')) act('undo', {}, 'Pick removed'); });
    on('#finalize', async () => { if (await confirmBox('Finalize tournament?', 'This freezes the scores and updates Past Winners.', 'Finalize')) act('finalize', { sideBetWinner: $('#sbw').value || null }, 'Tournament finalized'); });
    on('#del', async () => {
      if (!(await confirmBox('Delete this draft?', 'This cannot be undone.', 'Delete'))) return;
      guard(async () => { await api('DELETE', `/admin/draft/${id}`); await loadIndex(); go('#/admin'); });
    });
    on('#rand', async () => {
      if (d.orderSet?.how && !(await confirmBox('Randomize again?', 'Everyone can see how many times the order has been randomized, so this will show as a re-roll.', 'Randomize'))) return;
      act('order', { randomize: true }, 'Order randomized');
    });
    // The arrows rearrange the list on screen. Nothing is saved, and nobody is told how the
    // order was decided, until one of the two buttons is pressed.
    let pending = [...d.order];
    const drawOrder = () => {
      const locked = d.picks.length > 0;
      const dirty = pending.some((x, i) => x !== d.order[i]);
      $('#orderList').innerHTML = pending.map((mid, i) => `<li><span class="n">${i + 1}</span><span class="grow">${esc(mgrName(d, mid))}</span>${locked ? '' : `<button class="btn sm" data-up="${i}" ${i ? '' : 'disabled'}>&uarr;</button><button class="btn sm" data-down="${i}" ${i < pending.length - 1 ? '' : 'disabled'}>&darr;</button>`}</li>`).join('');
      $('#orderNote').innerHTML = dirty ? '<b>Moved but not saved yet.</b>' : esc(orderNote(d));
      if ($('#saveOrder')) {
        $('#saveOrder').disabled = !dirty;
        $('#saveOrder').classList.toggle('primary', dirty);
        $('#rand').classList.toggle('primary', !dirty);
      }
      $$('#orderList [data-up],#orderList [data-down]').forEach((b) => (b.onclick = () => {
        const i = Number(b.dataset.up ?? b.dataset.down);
        const j = b.dataset.up !== undefined ? i - 1 : i + 1;
        [pending[i], pending[j]] = [pending[j], pending[i]];
        drawOrder();
      }));
    };
    drawOrder();
    on('#saveOrder', () => act('order', { order: pending }, 'Order saved'));
    // The roster, drawn from the people list rather than from this draft, so everyone who has
    // ever played is there to tick in or out.
    let roster = [];
    const drawRoster = async () => {
      if (!$('#mgrs')) return;
      roster = (await api('GET', '/admin/people')).people;
      const playing = new Set(d.managers.map((m) => personSlug(m.name)));
      $('#mgrs').innerHTML = rosterRows(roster, playing);
      $$('#mgrs [data-play]').forEach((cb) => (cb.onchange = () => {
        cb.closest('.rrow').classList.toggle('on', cb.checked);
        countRoster();
      }));
      countRoster();
    };
    const countRoster = () => {
      const n = $$('#mgrs [data-play]:checked').length;
      if ($('#mgrCount')) $('#mgrCount').textContent = `${n} playing this week`;
    };
    const collect = () => $$('#mgrs .rrow').filter((r) => $('[data-play]', r).checked).map((r) => {
      const key = r.dataset.key;
      const p = roster.find((x) => x.key === key);
      const existing = d.managers.find((m) => personSlug(m.name) === key);
      return { id: existing?.id, name: p.name, pin: $('.rpin', r).value.trim() };
    });
    const saveMgrs = (force = false) => guard(async () => {
      try {
        d = await api('POST', `/admin/draft/${id}/managers`, { managers: collect(), force });
      } catch (e) {
        // The server refuses to throw picks away until it has been told to.
        if (/already have picks/.test(e.message)) {
          const gone = d.managers.filter((m) => !collect().some((x) => x.id === m.id));
          const lost = d.picks.filter((pk) => gone.some((m) => m.id === pk.managerId)).length;
          const ok = await confirmBox('Remove them from this draft?',
            `${gone.map((m) => esc(m.name)).join(', ')} already ${gone.length === 1 ? 'has' : 'have'} picks. Removing ${gone.length === 1 ? 'them' : 'them'} throws <b>${lost} pick${lost === 1 ? '' : 's'}</b> away and changes the order for everyone else.`,
            'Remove anyway');
          if (!ok) return;
          d = await api('POST', `/admin/draft/${id}/managers`, { managers: collect(), force: true });
        } else throw e;
      }
      toast('Managers saved');
      draw();
    });
    drawRoster().catch((e) => { if ($('#mgrs')) $('#mgrs').innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
    on('#addMgr', () => guard(async () => {
      const name = $('#newMgr').value.trim();
      if (!name) return;
      await api('POST', '/admin/people', { name, action: 'add' });
      $('#newMgr').value = '';
      toast(`${name} added to the list`);
      await drawRoster();
    }));
    on('#saveMgrs', () => saveMgrs());
    on('#saveLink', () => act('settings', { eventInput: $('#eventInput').value }, 'Link saved'));
    on('#loadEspn', () => guard(async () => {
      await api('POST', `/admin/draft/${id}/settings`, { eventInput: $('#eventInput').value });
      d = await api('POST', `/admin/draft/${id}/field`, { source: 'espn' });
      toast(`ESPN field loaded: ${d.sources?.espn || d.field.length} golfers`);
      draw();
    }));
    on('#pasteReplace', () => act('field', { source: 'paste', names: $('#names').value, mode: 'replace' }, 'Pasted list saved'));
    on('#pasteAppend', () => act('field', { source: 'paste', names: $('#names').value, mode: 'append' }, 'Golfers added'));
    on('#pasteClear', () => act('field', { source: 'clear-paste' }, 'Pasted list cleared'));
    on('#dkClear', async () => { if (await confirmBox('Remove DraftKings file?', 'Salaries and salary sorting will be removed from this draft. Saved name pairings are kept.', 'Remove')) act('dk-clear', {}, 'DraftKings file removed'); });
    const dkFile = $('#dkFile');
    if (dkFile) dkFile.onchange = () => guard(async () => {
      const file = dkFile.files[0];
      if (!file) return;
      if (file.size > 2_000_000) throw new Error('That file is too large to be a DraftKings salary export.');
      const csv = await file.text();
      d = await api('POST', `/admin/draft/${id}/dk`, { csv, fileName: file.name });
      const u = d.dkStatus?.unmatched?.length || 0;
      toast(`${d.dkStatus.matched} golfers matched${u && d.fieldSource !== 'dk' ? `, ${u} need a look` : ''}`, 4000);
      draw();
    });
    const showSal = $('#showSal');
    if (showSal) showSal.onchange = () => act('settings', { showSalaries: showSal.checked }, showSal.checked ? 'Salaries shown' : 'Salaries hidden');
    $$('.pair-row').forEach((row) => $$('button[data-act]', row).forEach((b) => (b.onclick = () => {
      const fromName = row.dataset.from;
      if (b.dataset.act === 'ignore') return act('pair', { fromName, ignore: true }, `${fromName} marked not in field`);
      const toKey = $('.pairSel', row).value;
      if (!toKey) return toast('Choose a golfer first');
      act('pair', { fromName, toKey }, 'Paired and saved');
    })));
    const aliasBox = $('#aliasBox');
    (async () => {
      const box = $('#pushAdmin');
      if (!box) return;
      const r = await api('GET', `/admin/draft/${id}/push`).catch(() => null);
      if (!$('#pushAdmin')) return;
      if (!r) { box.textContent = "Couldn't load this."; return; }
      if (!r.configured) { box.innerHTML = '<div class="notice bad">Notifications are not set up on the server. Add the VAPID keys in Netlify and redeploy.</div>'; return; }
      const off = r.managers.filter((m) => !m.devices);
      box.innerHTML = `<div class="table-wrap"><table class="small"><tbody>${r.managers.map((m) => `<tr><td>${esc(m.name)}</td><td class="num">${m.devices ? `<span class="pill good">${m.devices} device${m.devices === 1 ? '' : 's'}</span>` : '<span class="muted">not signed up</span>'}</td></tr>`).join('')}</tbody></table></div>
        ${off.length ? `<p class="tiny muted" style="margin-top:8px">${esc(off.map((m) => m.name).join(', '))} will need a text message the old fashioned way.</p>` : ''}`;
    })();
    if (aliasBox) aliasBox.ontoggle = () => { if (aliasBox.open) loadAliases(); };
    async function loadAliases() {
      const { aliases } = await api('GET', '/admin/aliases').catch(() => ({ aliases: {} }));
      const entries = Object.entries(aliases);
      const nameFor = (k) => d.field.find((f) => f.key === k)?.name || k;
      $('#aliasList').innerHTML = entries.length
        ? entries.map(([from, to]) => `<div class="row between" style="padding:4px 0;border-bottom:1px solid var(--line)"><span>${esc(from)} &rarr; ${esc(nameFor(to))}</span><button class="btn sm danger" data-alias="${esc(from)}">Forget</button></div>`).join('')
        : 'No saved pairings yet.';
      $$('[data-alias]').forEach((b) => (b.onclick = () => guard(async () => {
        await api('DELETE', `/admin/aliases?name=${encodeURIComponent(b.dataset.alias)}`);
        d = await api('POST', `/admin/draft/${id}/rebuild`);
        draw();
        $('#aliasBox').open = true;
        loadAliases();
      })));
    }
    if ($('#editPicks')) {
      const ord = (n) => { const x = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (x[(v - 20) % 10] || x[v] || x[0]); };
      const starters = d.settings.starters;
      const fillPicks = () => {
        const mine = d.picks.filter((x) => x.managerId === $('#epMgr').value).sort((a, b) => a.round - b.round);
        $('#epPick').innerHTML = mine.map((x) => `<option value="${x.n}">${ord(x.round)} pick: ${esc(x.name)}${x.round > starters ? ' (backup)' : ''}</option>`).join('');
      };
      const fillGolfers = () => {
        const q = $('#epSearch').value.trim().toLowerCase();
        const owner = new Map(d.picks.map((x) => [x.key, x]));
        const list = d.field.filter((f) => !q || f.name.toLowerCase().includes(q));
        const free = list.filter((f) => !owner.has(f.key));
        const taken = list.filter((f) => owner.has(f.key));
        $('#epGolfer').innerHTML = (free.length ? `<optgroup label="Undrafted">${free.map((f) => `<option value="${esc(f.key)}">${esc(f.name)}</option>`).join('')}</optgroup>` : '')
          + (taken.length ? `<optgroup label="Already drafted (swap)">${taken.map((f) => { const o = owner.get(f.key); return `<option value="${esc(f.key)}">${esc(f.name)} (${esc(mgrName(d, o.managerId))}, ${ord(o.round)} pick)</option>`; }).join('')}</optgroup>` : '');
      };
      $('#epMgr').onchange = fillPicks;
      $('#epSearch').oninput = fillGolfers;
      fillPicks();
      fillGolfers();
      $('#epGo').onclick = async () => {
        const p = d.picks.find((x) => x.n === Number($('#epPick').value));
        const g = d.field.find((f) => f.key === $('#epGolfer').value);
        if (!p || !g) return toast('Choose a pick and a golfer');
        if (g.key === p.key) return toast(`${g.name} is already in that spot`);
        const who = mgrName(d, p.managerId);
        const other = d.picks.find((x) => x.key === g.key);
        let ok;
        if (other) {
          const them = mgrName(d, other.managerId);
          ok = await confirmBox(`Swap golfers?`, `<b>${esc(g.name)}</b> is ${esc(them)}'s ${ord(other.round)} pick.<br><br>${esc(who)}'s ${ord(p.round)} pick: ${esc(p.name)} &rarr; <b>${esc(g.name)}</b><br>${esc(them)}'s ${ord(other.round)} pick: ${esc(g.name)} &rarr; <b>${esc(p.name)}</b><br><br>Both changes count for the full tournament.`, 'Swap');
        } else {
          ok = await confirmBox(`Replace ${who}'s ${ord(p.round)} pick?`, `${esc(p.name)} &rarr; <b>${esc(g.name)}</b><br><br>${esc(g.name)}'s full tournament will count for ${esc(who)}. ${esc(p.name)} will no longer count.`, 'Replace');
        }
        if (!ok) return;
        act('replace-pick', { n: p.n, golferKey: g.key, swap: !!other }, other ? 'Golfers swapped' : 'Pick replaced');
      };
    }
    $('#ovForm').onsubmit = (e) => {
      e.preventDefault();
      const f = e.target;
      act('override', { name: f.name.value, status: f.status.value || null, started: f.started.value === '' ? undefined : f.started.value === 'true', rounds: [1, 2, 3, 4].map((r) => f[`r${r}`].value || null) }, 'Fix saved');
    };
    $$('[data-clear]').forEach((b) => (b.onclick = () => act('override', { name: b.dataset.clear, clear: true }, 'Fix cleared')));
    $('#format').onsubmit = (e) => {
      e.preventDefault();
      const f = e.target;
      act('settings', {
        settings: { rounds: f.rounds.value, starters: f.starters.value, counting: f.counting.value, penalty: f.penalty.value, par: f.par.value, hasCut: f.hasCut.checked, cut: { top: f.cutTop.value, ties: f.cutTies.checked } },
      }, 'Format saved');
    };
    $('#details').onsubmit = (e) => {
      e.preventDefault();
      const f = e.target;
      act('settings', {
        name: f.name.value, year: f.year.value, entryFee: f.entryFee.value, isMajor: f.isMajor.checked,
        payouts: (d.payouts || []).map((_, i) => ({ place: f[`place${i}`].value, prize: f[`prize${i}`].value })),
        sideBet: { entry: f.sbEntry.value, payout: f.sbPayout.value },
      }, 'Details saved');
    };
  }
  draw();
  loadIndex();
}

async function renderWinnersEditor() {
  let { winners } = await api('GET', '/history');
  const cols = [['year', 'Year', 70], ['tournament', 'Tournament', 160], ['winner', 'Winner', 110], ['winnerDraftPos', 'Pos', 60], ['runnerUp', 'Runner-up', 110], ['runnerUpDraftPos', 'Pos', 60], ['sideBet', 'Side bet', 110]];
  const draw = () => {
    app.innerHTML = `<div class="hero"><div><h1>Edit past winners</h1></div><div class="row"><button class="btn" id="add">Add row</button><button class="btn primary" id="save">Save</button></div></div>
      <div class="card"><div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${c[1]}</th>`).join('')}<th></th></tr></thead><tbody>
      ${winners.map((w, i) => `<tr data-i="${i}">${cols.map(([k, , wd]) => `<td><input data-k="${k}" value="${esc(w[k] ?? '')}" style="width:${wd}px" /></td>`).join('')}<td><button class="btn sm danger" data-del="${i}">&times;</button></td></tr>`).join('')}
      </tbody></table></div></div>`;
    const sync = () => { winners = $$('tbody tr').map((tr, i) => { const o = { ...winners[i] }; $$('input', tr).forEach((inp) => { const v = inp.value.trim(); o[inp.dataset.k] = v === '' ? null : inp.dataset.k === 'year' ? Number(v) : v; }); return o; }); };
    $('#add').onclick = () => { sync(); winners.push({ year: new Date().getFullYear() }); draw(); };
    $$('[data-del]').forEach((b) => (b.onclick = () => { sync(); winners.splice(Number(b.dataset.del), 1); draw(); }));
    $('#save').onclick = () => guard(async () => { sync(); await api('PUT', '/admin/winners', { winners }); toast('Saved'); });
  };
  draw();
}

route();
