// Fantasy Golf Draft - single page app (no build step)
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

async function api(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (adminToken()) headers.authorization = `Bearer ${adminToken()}`;
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (data && data.offline) offlineSince = data.cachedAt || offlineSince;
  else if (method === 'GET' && res.ok) offlineSince = null;
  if (res.status === 401 && path.startsWith('/admin') && path !== '/admin/login') {
    store.del('adminToken');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Offline support. Registered late so it never delays first paint.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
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
  try { return await fn(); } catch (e) { toast(e.message, 4000); }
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
const mgrDot = (draft, id) => `<i class="mdot" style="background:${mgrColor(draft, id)[0]}"></i>`;
const fmtSalary = (n) => `$${Number(n).toLocaleString('en-US')}`;
const statusLabel = { setup: 'Setting up', drafting: 'Drafting', live: 'Live', final: 'Final' };

// ---------- theme ----------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  store.set('theme', t);
  document.querySelector('meta[name=theme-color]').content = t === 'arena' ? '#1b1040' : '#0b5d2e';
}
$('#themeToggle').onclick = () => {
  const cur = document.documentElement.dataset.theme || 'golf';
  applyTheme(cur === 'golf' ? 'arena' : 'golf');
};
try { const t = localStorage.getItem('theme'); applyTheme(t ? JSON.parse(t) : 'golf'); } catch { applyTheme('golf'); }

// ---------- routing ----------
let index = { currentId: null, drafts: [] };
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
  const p = $('#draftPicker');
  p.innerHTML = index.drafts.length
    ? index.drafts.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}${d.status === 'final' ? '' : ` (${statusLabel[d.status]})`}</option>`).join('')
    : '<option value="">No tournaments yet</option>';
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
const MORE_VIEWS = ['rules', 'history', 'admin', 'sidebet'];

function setTabs(draft, active) {
  const t = $('#tabs');
  const links = [];
  if (draft) {
    const base = `#/d/${draft.id}`;
    links.push(['draft', `${base}/draft`, 'Draft']);
    links.push(['leaderboard', `${base}/leaderboard`, 'Standings']);
    links.push(['cut', `${base}/cut`, 'Cut']);
    links.push(['field', `${base}/field`, 'Field']);
    links.push(['rules', `${base}/rules`, 'Rules']);
  }
  links.push(['history', '#/history', 'Past Winners']);
  links.push(['admin', '#/admin', 'Admin']);
  t.innerHTML = links.map(([k, href, label]) => `<a href="${href}" class="${k === active ? 'active' : ''}">${label}</a>`).join('');
  if (draft) $('#draftPicker').value = draft.id;
  drawBottomNav(draft, active);
}

function drawBottomNav(draft, active) {
  const nav = $('#bottomnav');
  if (!draft) { nav.innerHTML = ''; return; }
  const base = `#/d/${draft.id}`;
  const items = [
    ['draft', `${base}/draft`, 'Draft'],
    ['leaderboard', `${base}/leaderboard`, 'Standings'],
    ['cut', `${base}/cut`, 'Cut'],
    ['field', `${base}/field`, 'Field'],
  ];
  nav.innerHTML = items.map(([k, href, label]) =>
    `<a href="${href}" class="${k === active ? 'on' : ''}">${NAV_ICON[k]}${label}</a>`).join('') +
    `<a href="#" id="moreTab" class="${MORE_VIEWS.includes(active) ? 'on' : ''}">${NAV_ICON.more}More</a>`;
  $('#moreTab').onclick = (e) => { e.preventDefault(); showMore(draft); };
}

async function route() {
  clearTimers();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  window.scrollTo({ top: 0, behavior: 'instant' });
  try {
    if (!parts.length) {
      await loadIndex();
      if (!index.currentId) return renderEmpty();
      return go(`#/d/${index.currentId}`, true);
    }
    if (parts[0] === 'history') { setTabs(await currentDraftStub(), 'history'); return renderHistory(); }
    if (parts[0] === 'admin') {
      setTabs(await currentDraftStub(), 'admin');
      if (!isAdmin()) return renderLogin();
      if (parts[1] === 'new') return renderCreate();
      if (parts[1] === 'winners') return renderWinnersEditor();
      if (parts[1]) return renderManage(parts[1]);
      return renderAdminHome();
    }
    if (parts[0] === 'd' && parts[1]) {
      const [draft] = await Promise.all([api('GET', `/draft/${parts[1]}`), loadIndex()]);
      let view = parts[2];
      if (!view) view = draft.status === 'setup' || draft.status === 'drafting' ? 'draft' : 'leaderboard';
      setTabs(draft, view === 'sidebet' ? 'leaderboard' : view);
      if (view === 'draft') return renderDraftRoom(draft);
      if (view === 'leaderboard') return renderLeaderboard(draft);
      if (view === 'cut') return renderCut(draft);
      if (view === 'field') return renderField(draft);
      if (view === 'sidebet') return go(`#/d/${draft.id}/leaderboard`, true);
      if (view === 'rules') return renderRules(draft);
    }
    app.innerHTML = '<div class="card pad">Page not found. <a href="#/">Go home</a></div>';
  } catch (e) {
    app.innerHTML = `<div class="notice bad">${esc(e.message)}</div><p><a href="#/">Back to home</a></p>`;
  }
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

function renderDraftRoom(draft) {
  let state = draft;
  let search = '';
  // Watchlist: the logged-in manager's starred golfers, in their order. null until loaded.
  let watch = null;
  let watchFor = null;
  let view = 'all';
  const adminLists = {}; // managerId -> { pick, keys } for picking on someone's behalf
  // Once the draft is done the player list has nothing left to do, so phones open on the board.
  let show = draft.status === 'setup' || draft.status === 'drafting' ? 'players' : 'board';
  app.innerHTML = `
    <div class="hero">
      <div><h1>${esc(draft.name)}</h1><div class="meta" id="dMeta"></div></div>
      <div class="row" id="whoami"></div>
    </div>
    <div id="clock"></div>
    <div class="mobile-tabs"><button class="btn ${show === 'board' ? 'on' : ''}" data-show="board">Draft Board</button><button class="btn ${show === 'players' ? 'on' : ''}" data-show="players">Players</button></div>
    <div class="draft-layout" data-show="${show}">
      <section class="card players">
        <div class="pad" style="padding-bottom:10px">
          <div class="seg" id="viewSeg"><button type="button" data-view="all" class="on">All golfers</button><button type="button" data-view="mine">My list <span id="watchCount"></span></button></div>
          <input id="search" type="search" placeholder="Search golfers" style="width:100%;margin-top:10px" autocomplete="off" />
          <div class="row between tiny muted" style="margin-top:8px"><span id="availCount"></span><label><input type="checkbox" id="hideTaken" checked /> Hide drafted</label></div>
        </div>
        <div class="list" id="plist"></div>
      </section>
      <section class="card board-pane"><div class="table-wrap" id="board"></div></section>
    </div>`;

  $$('.mobile-tabs .btn').forEach((b) => (b.onclick = () => {
    show = b.dataset.show;
    $('.draft-layout').dataset.show = show;
    $$('.mobile-tabs .btn').forEach((x) => x.classList.toggle('on', x.dataset.show === show));
  }));
  $('#search').oninput = (e) => { search = e.target.value.toLowerCase(); drawPlayers(); };
  $$('#viewSeg button').forEach((b) => (b.onclick = () => {
    view = b.dataset.view;
    $$('#viewSeg button').forEach((x) => x.classList.toggle('on', x === b));
    drawPlayers();
  }));

  async function loadWatch() {
    const m = me(state);
    if (!m) { watch = null; watchFor = null; return; }
    if (watchFor === m.managerId && watch) return;
    watchFor = m.managerId;
    try {
      watch = (await api('POST', `/draft/${state.id}/watchlist`, { managerId: m.managerId, pin: m.pin })).keys;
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
  $('#hideTaken').onchange = drawPlayers;

  function drawWho() {
    const m = me(state);
    $('#whoami').innerHTML = m
      ? `<span class="pill good">You are ${esc(mgrName(state, m.managerId))}</span><button class="btn sm" id="chPin">Change PIN</button><button class="btn sm" id="notMe">Switch</button>`
      : `<button class="btn primary" id="iAm">Manager Login</button>`;
    if ($('#notMe')) $('#notMe').onclick = () => { forgetMe(state.id); watch = null; watchFor = null; drawAll(); };
    if ($('#chPin')) $('#chPin').onclick = () => changePin(state, m);
    if ($('#iAm')) $('#iAm').onclick = () => identify(state).then(drawAll);
  }
  function drawClock() {
    const c = state.onClock;
    const m = me(state);
    const meta = [`<span class="pill ${state.status === 'drafting' ? 'live' : ''}">${statusLabel[state.status]}</span>`, `<span class="pill">${state.picks.length} of ${state.totalPicks} picks</span>`];
    $('#dMeta').innerHTML = meta.join('');
    const el = $('#clock');
    if (state.status === 'setup') {
      el.innerHTML = `<div class="clock"><div><div class="big">Draft hasn't started</div><div class="small">The admin will open the draft when everyone is ready. This page updates on its own.</div></div></div>`;
    } else if (c) {
      const mine = m && m.managerId === c.managerId;
      // One tap from the top of a list: your own when it's your turn, or (admin) the list of whoever is up.
      let quick = '';
      if (mine && watch) {
        const g = topAvailable(watch);
        quick = g
          ? `<div class="quick"><span class="small">Top of your list</span><button class="btn accent" data-quick="${esc(g.key)}">Draft ${esc(g.name)}</button></div>`
          : watch.length ? '<div class="quick small">Everyone on your list is gone.</div>' : '';
      } else if (!mine && isAdmin()) {
        const cached = adminLists[c.managerId];
        if (!cached || cached.pick !== c.pick) {
          adminLists[c.managerId] = { pick: c.pick, keys: null };
          api('GET', `/admin/draft/${state.id}/watchlist/${c.managerId}`).then((r) => { adminLists[c.managerId].keys = r.keys; drawClock(); }).catch(() => {});
        }
        const g = cached?.keys ? topAvailable(cached.keys) : null;
        if (g) quick = `<div class="quick"><span class="small">Top of ${esc(mgrName(state, c.managerId))}'s list</span><button class="btn accent" data-quick="${esc(g.key)}">Pick ${esc(g.name)} for them</button></div>`;
      }
      el.innerHTML = `<div class="clock ${mine ? 'me' : ''}"><div><div class="small">Round ${c.round}, pick ${c.pick}${c.round > state.settings.starters ? ' (substitute round)' : ''}</div><div class="big">${mine ? "You're on the clock" : `On the clock: ${esc(mgrName(state, c.managerId))}`}</div></div>
        <div class="row" style="gap:8px">${quick}${isAdmin() ? `<button class="btn sm" id="undo" style="background:rgba(255,255,255,.15);color:inherit;border-color:rgba(255,255,255,.4)">Undo last pick</button>` : ''}</div></div>`;
      $$('[data-quick]', el).forEach((b) => (b.onclick = () => pick(b.dataset.quick)));
      if ($('#undo')) $('#undo').onclick = () => guard(async () => { if (await confirmBox('Undo last pick?', 'This removes the most recent pick.', 'Undo')) { state = await api('POST', `/admin/draft/${state.id}/undo`); drawAll(); } });
    } else {
      el.innerHTML = `<div class="clock"><div><div class="big">The draft is complete</div><div class="small">Good luck, everyone.</div></div><a class="btn accent" href="#/d/${state.id}/leaderboard">View leaderboard</a></div>`;
    }
  }
  function drawPlayers() {
    const taken = new Map(state.picks.map((p) => [p.key, p]));
    const hide = $('#hideTaken').checked;
    const c = state.onClock;
    const m = me(state);
    const canPick = c && (isAdmin() || (m && m.managerId === c.managerId));
    const starred = new Set(watch || []);
    const canStar = !!m && !!watch && state.status !== 'final';
    const avail = (watch || []).filter((k) => !taken.has(k)).length;
    $('#watchCount').textContent = watch && watch.length ? `(${avail})` : '';
    $('#availCount').textContent = `${state.field.length - taken.size} available`;
    const matches = (g) => (!hide || !taken.has(g.key)) && (!search || g.name.toLowerCase().includes(search));
    const star = (g) => (canStar ? `<button type="button" class="star ${starred.has(g.key) ? 'on' : ''}" data-star="${esc(g.key)}" title="${starred.has(g.key) ? 'Remove from my list' : 'Add to my list'}" aria-label="${starred.has(g.key) ? 'Remove from my list' : 'Add to my list'}">${starred.has(g.key) ? '&#9733;' : '&#9734;'}</button>` : '');
    const action = (g) => {
      const t = taken.get(g.key);
      return t ? `<span class="tiny muted">${esc(mgrName(state, t.managerId))} R${t.round}</span>` : `<button class="btn sm ${canPick ? 'primary' : ''}" data-pick="${esc(g.key)}" ${canPick ? '' : 'disabled'}>Draft</button>`;
    };
    const info = (g) => `<span class="nm">${esc(g.name)}${g.teeTime ? `<div class="tiny muted">${esc(fmtTee(g.teeTime))}</div>` : ''}</span>
      ${state.showSalaries !== false && g.salary ? `<span class="sal">${fmtSalary(g.salary)}</span>` : ''}`;

    if (view === 'mine') {
      if (!m) {
        $('#plist').innerHTML = `<div class="pad muted small">Log in as a manager to build your list. Star golfers you want, put them in order, and when you're on the clock the top one is a single tap away. Nobody else can see it.</div>`;
        return;
      }
      if (!watch) { $('#plist').innerHTML = '<div class="pad muted small">Loading your list...</div>'; return; }
      const rows = watch.map((k) => state.field.find((g) => g.key === k)).filter(Boolean).filter(matches);
      let rank = 0;
      $('#plist').innerHTML = rows.length
        ? rows.map((g) => {
            const t = taken.has(g.key);
            const i = watch.indexOf(g.key);
            return `<div class="player watch-row ${t ? 'gone' : ''}">
              <span class="wrank">${t ? '' : ++rank}</span>
              ${info(g)}
              <span class="reorder"><button type="button" data-up="${esc(g.key)}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">&#9650;</button><button type="button" data-down="${esc(g.key)}" ${i === watch.length - 1 ? 'disabled' : ''} aria-label="Move down">&#9660;</button></span>
              ${star(g)}${action(g)}
            </div>`;
          }).join('')
        : `<div class="pad muted small">${watch.length ? 'Everyone on your list has been drafted. Uncheck Hide drafted to see them.' : 'Your list is empty. Tap the star next to any golfer on All golfers to add him. Only you can see your list.'}</div>`;
    } else {
      const list = state.field.filter(matches);
      $('#plist').innerHTML = list.length
        ? list.map((g) => `<div class="player">${star(g)}${info(g)}${action(g)}</div>`).join('')
        : `<div class="pad muted">${state.field.length ? 'No golfers match.' : 'The field has not been loaded yet.'}</div>`;
    }
    $$('#plist [data-pick]').forEach((b) => (b.onclick = () => pick(b.dataset.pick)));
    $$('#plist [data-star]').forEach((b) => (b.onclick = () => toggleWatch(b.dataset.star)));
    $$('#plist [data-up]').forEach((b) => (b.onclick = () => moveWatch(b.dataset.up, -1)));
    $$('#plist [data-down]').forEach((b) => (b.onclick = () => moveWatch(b.dataset.down, 1)));
  }
  function drawBoard() {
    const n = state.order.length;
    const rounds = state.settings.rounds;
    const byCell = new Map(state.picks.map((p) => [`${p.round}:${p.managerId}`, p]));
    const m = me(state);
    const c = state.onClock;
    let html = `<table class="board"><thead><tr><th>Rd</th>${state.order.map((id, i) => `<th class="${m && m.managerId === id ? 'me' : ''}">${i + 1}. ${esc(mgrName(state, id))}</th>`).join('')}</tr></thead><tbody>`;
    for (let r = 1; r <= rounds; r++) {
      html += `<tr class="${r > state.settings.starters ? 'subround' : ''}"><td class="rd">${r}${r > state.settings.starters ? '<div class="tiny">SUB</div>' : ''}</td>`;
      state.order.forEach((id, slot) => {
        const p = byCell.get(`${r}:${id}`);
        const pickNo = (r - 1) * n + (r % 2 === 1 ? slot : n - 1 - slot) + 1;
        const now = c && c.round === r && c.managerId === id;
        html += `<td class="${now ? 'now' : ''}">${p ? `${esc(p.name)}` : now ? '<b>On the clock</b>' : ''}<span class="pk">#${pickNo}</span></td>`;
      });
      html += '</tr>';
    }
    $('#board').innerHTML = html + '</tbody></table>';
  }
  function drawAll() { if (!$('#plist')) return; drawWho(); drawClock(); drawPlayers(); drawBoard(); loadWatch(); }

  async function pick(key) {
    const g = state.field.find((x) => x.key === key);
    const c = state.onClock;
    const m = me(state);
    const asAdmin = isAdmin() && (!m || m.managerId !== c.managerId);
    const ok = await confirmBox(`Draft ${g.name}?`, `${asAdmin ? `Admin pick for <b>${esc(mgrName(state, c.managerId))}</b>. ` : ''}Round ${c.round}, pick ${c.pick}.`, 'Draft');
    if (!ok) return;
    await guard(async () => {
      state = await api('POST', `/draft/${state.id}/pick`, { managerId: m?.managerId || c.managerId, pin: m?.pin, golferKey: key });
      toast(`${g.name} drafted`);
      drawAll();
    });
  }

  drawAll();
  let lastSig = '';
  every(async () => {
    try {
      const d = await api('GET', `/draft/${state.id}`);
      const sig = `${d.updatedAt}|${d.picks.length}|${d.status}`;
      if (sig !== lastSig) { lastSig = sig; state = d; drawAll(); }
    } catch {}
  }, 2500);
}

async function identify(draft) {
  const m = $('#modal');
  m.innerHTML = `<h3>Who are you?</h3>
    <form method="dialog" class="stack">
      <label class="field">Manager<select name="mid">${draft.managers.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></label>
      <label class="field">PIN<input name="pin" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="4-digit PIN" /></label>
      <div class="notice bad" id="pinErr" hidden></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Continue</button></div>
    </form>`;
  m.showModal();
  return new Promise((resolve) => {
    const form = $('form', m);
    form.onsubmit = async (e) => {
      if (e.submitter?.value !== 'ok') { m.close(); return resolve(false); }
      e.preventDefault();
      const managerId = form.mid.value;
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

function renderLeaderboard(draft) {
  app.innerHTML = `<div class="hero"><div><h1>${esc(draft.name)}</h1><div class="meta" id="lbMeta"></div></div>
    <div class="row">${isAdmin() && draft.status !== 'final' ? '<button class="btn sm" id="refresh">Refresh</button>' : ''}</div></div>
    <div id="lbErr"></div><div id="lb">${skeleton(7)}</div>`;
  const draw = async (force) => {
    if (!$('#lb')) return;
    const [lb, cut] = await Promise.all([
      api('GET', `/draft/${draft.id}/scores${force ? '?refresh=1' : ''}`),
      api('GET', `/draft/${draft.id}/cut`).catch(() => null),
    ]);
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
      <thead><tr><th>Pos</th><th>Manager</th><th class="num">To par</th>${wp ? `<th class="num">Win chance</th><th class="num hide-sm">Top ${wp.paid}</th>` : ''}<th class="num ${wp ? 'hide-sm' : ''}">Strokes</th><th class="num hide-sm">Pick</th></tr></thead><tbody>
      ${lb.teams.map((t) => `<tr class="${t.rank === 1 ? 'first' : ''} ${t.managerId === mine ? 'mine' : ''}"><td class="rank">${t.rank}</td><td class="mgr">${mgrDot(draft, t.managerId)}<a href="#" class="jump" data-team="${esc(t.managerId)}">${esc(t.manager)}</a>${t.tiedOnScore && started ? ` <button type="button" class="tb-chip" data-tb="${esc(t.managerId)}">Tiebreaker</button>` : ''}</td>
        <td class="num score ${parCls(t.toPar)}">${esc(t.toParDisplay)}</td>${wpCells(t)}<td class="num strokes ${wp ? 'hide-sm' : ''}">${t.strokes || '-'}</td><td class="num hide-sm muted">${t.draftPos}</td></tr>`).join('')}
      </tbody></table></div>
      ${wp ? `<p class="wp-note">Win chance: the rest of the tournament played out ${wp.sims.toLocaleString()} times from live scores, including who misses the cut and takes ${lb.settings.penalty}s.<span class="hide-sm"> Top ${wp.paid} is the chance of finishing in the money.</span> Every golfer is treated as equally good from here, so it sharpens as the week goes on.</p>` : ''}</div>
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
    const sideBet = sb.length ? `<section class="card">
      <div class="pad" style="padding-bottom:6px"><h2 style="margin:0">Side bet</h2>
        <p class="tiny muted" style="margin:4px 0 0">Best single backup golfer. Ties go to the better second backup.${draft.sideBet?.payout ? ` Payout ${esc(draft.sideBet.payout)}.` : ''}</p>
        ${lb.final && lb.sideBetWinner ? `<p class="tiny" style="margin:6px 0 0"><b>Winner: ${esc(lb.sideBetWinner)}</b></p>` : lb.sideBetTie ? '<p class="tiny muted" style="margin:6px 0 0">Tied at the top. The admin picks the winner at finalize.</p>' : ''}</div>
      <div class="table-wrap"><table class="standings sb"><thead><tr><th>Pos</th><th>Manager</th><th>Best backup</th><th class="num">Score</th><th class="hide-sm">Next backup</th></tr></thead><tbody>
      ${sb.map((x) => `<tr class="${x.rank === 1 ? 'first' : ''} ${x.managerId === mine ? 'mine' : ''}">
        <td class="rank">${x.rank}</td><td class="mgr">${mgrDot(draft, x.managerId)}${esc(x.manager)}</td>
        <td class="g">${esc(x.golfers[0]?.name || '')}${x.golfers[0] && x.golfers[0].status !== 'active' ? ` <span class="badge out">${esc(x.golfers[0].status.toUpperCase())}</span>` : ''}</td>
        <td class="num score ${parCls(x.golfers[0]?.teamToPar)}">${esc(fmtPar(x.golfers[0]?.teamToPar))}</td>
        <td class="hide-sm muted">${x.golfers[1] ? `${esc(x.golfers[1].name)}, ${esc(fmtPar(x.golfers[1].teamToPar))}` : ''}</td></tr>`).join('')}
      </tbody></table></div></section>` : '';

    // Your own team first, then everyone else in rank order.
    const ordered = mine ? [...lb.teams].sort((a, b) => (b.managerId === mine) - (a.managerId === mine)) : lb.teams;
    const cards = ordered.map((t) => `<article class="card team ${t.managerId === mine ? 'mine' : ''}" id="team-${esc(t.managerId)}">
      <div class="team-head"><div class="row" style="gap:10px"><span class="rk">${t.rank}</span><div><h3 style="margin:0">${mgrDot(draft, t.managerId)}${esc(t.manager)}</h3><div class="tiny muted">${t.strokes ? `${t.strokes} strokes · ` : ''}${t.strokesComplete ? 'Final' : `${t.lineup.filter((g) => g.status === 'active').length} of ${t.lineup.length} still playing`}${t.replaced.length ? ` · ${t.replaced.map((r) => `${esc(r.name)} WD before start`).join(', ')}` : ''}</div></div></div>
      <div class="tot ${parCls(t.toPar)}">${esc(t.toParDisplay)}</div></div>
      <div class="table-wrap"><table><thead><tr><th class="hide-sm">Pos</th><th>Golfer</th><th class="c">Score</th><th class="c hide-sm">Today</th><th class="c">Thru</th><th class="c hide-sm">R1</th><th class="c hide-sm">R2</th><th class="c hide-sm">R3</th><th class="c hide-sm">R4</th><th class="num">Tot</th></tr></thead>
      <tbody>${t.lineup.map((g) => golferRow(g, g.counting ? '' : 'dim')).join('')}
      ${t.bench.filter((b) => !b.usedAsSub).map((g) => golferRow({ ...g, pos: `R${g.round}` }, 'bench-row')).join('')}</tbody></table></div>
    </article>`).join('');
    $('#lb').outerHTML = `<div id="lb">${standings}${cutStrip}${sideBet}<div class="legend tiny">
      <span><i class="sw sw-dim"></i>Faded row: doesn't count toward the team score</span>
      <span><i class="sw sw-bench"></i>Gray row: unused backup</span>
      <span><i class="sw sw-pen">&ndash;</i>Missed round: counts as ${lb.settings.penalty} shots</span>
    </div><div class="teams">${cards}</div></div>`;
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
  guard(draw);
  if ($('#refresh')) $('#refresh').onclick = () => guard(async () => { await draw(true); toast('Scores refreshed'); });
  if (draft.status !== 'final') every(() => draw().catch(() => {}), 60_000);
}

async function showScorecard(draft, key, name, g) {
  const m = $('#modal');
  m.classList.add('wide');
  m.onclose = () => m.classList.remove('wide');
  m.onclick = (e) => { if (e.target === m) m.close(); };
  const head = `<div class="sc-head"><div><h3 style="margin:0">${esc(name)}</h3>
    <div class="tiny muted">${g ? [g.pos && `Pos ${esc(g.pos)}`, g.status !== 'active' ? esc(g.status.toUpperCase()) : `${esc(fmtPar(g.teamToPar))} total`, g.thru && g.status === 'active' ? `Thru ${esc(g.thru)}` : ''].filter(Boolean).join(' · ') : ''}</div>${g?.subFor ? `<div class="tiny" style="margin-top:4px"><span class="badge">SUB</span> Subbed in for ${esc(g.subFor)}</div>` : ''}</div>
    <button class="btn sm" value="close" id="scClose">Close</button></div>`;
  m.innerHTML = `${head}${skeleton(4)}`;
  if (!m.open) m.showModal();
  $('#scClose').onclick = () => m.close();
  let data;
  try { data = await api('GET', `/draft/${draft.id}/scorecard?key=${encodeURIComponent(key)}`); }
  catch (e) { data = { available: false, reason: e.message }; }
  if (!m.open) return;
  if (!data.available) {
    m.innerHTML = `${head}<p class="muted" style="margin:18px 0 6px">${esc(data.reason || 'No scorecard available.')}</p>`;
    $('#scClose').onclick = () => m.close();
    return;
  }
  const rounds = data.rounds;
  const played = rounds.map((r) => (r ? r.filter(Boolean) : []));
  let sel = [3, 2, 1, 0].find((i) => played[i].length) ?? 0;
  const cls = (rel) => (rel === null || rel === undefined ? '' : rel <= -2 ? 'eagle' : rel === -1 ? 'birdie' : rel === 1 ? 'bogey' : rel >= 2 ? 'dbl' : '');
  const half = (card, from, label) => {
    const idx = Array.from({ length: 9 }, (_, i) => from + i);
    const pars = idx.map((i) => data.pars?.[i]);
    const parSum = pars.every((x) => x) ? pars.reduce((a, b) => a + b, 0) : '';
    const scores = idx.map((i) => card?.[i]);
    const sum = scores.some(Boolean) ? scores.reduce((a, h) => a + (h ? h[0] : 0), 0) : '';
    return `<table class="sc"><thead><tr><th>Hole</th>${idx.map((i) => `<th>${i + 1}</th>`).join('')}<th>${label}</th></tr></thead><tbody>
      <tr class="par"><td>Par</td>${pars.map((x) => `<td>${x ?? ''}</td>`).join('')}<td>${parSum}</td></tr>
      <tr><td>Score</td>${scores.map((h) => `<td>${h ? `<span class="sc-cell ${cls(h[1])}">${h[0]}</span>` : ''}</td>`).join('')}<td><b>${sum}</b></td></tr></tbody></table>`;
  };
  const draw = () => {
    const card = rounds[sel];
    const strokes = played[sel].reduce((a, h) => a + h[0], 0);
    const rel = played[sel].every((h) => h[1] !== null) ? played[sel].reduce((a, h) => a + h[1], 0) : null;
    const tabs = [0, 1, 2, 3].map((i) => `<button type="button" class="sc-tab ${i === sel ? 'on' : ''}" data-r="${i}" ${played[i].length ? '' : 'disabled'}><span class="long">Round&nbsp;</span><span class="short">R</span>${i + 1}</button>`).join('');
    const penalty = g && g.status !== 'active' && g.penaltyRounds?.[sel] ? `<p class="small pen" style="margin:6px 0 0">Counts as ${g.scoredRounds[sel]} for your team (missed round).</p>` : '';
    m.innerHTML = `${head}<div class="sc-tabs">${tabs}</div>
      ${card && played[sel].length ? `<div class="sc-sum small">${played[sel].length < 18 ? `Thru ${played[sel].length}:` : 'Final:'} ${rel !== null ? `<b>(${esc(fmtPar(rel))})</b> ` : ''}${strokes} total shots</div>
      <div class="sc-wrap">${half(card, 0, 'Out')}${half(card, 9, 'In')}</div>` : `<p class="muted">No holes played in round ${sel + 1}.</p>`}
      ${penalty}
      <div class="sc-legend tiny"><span><i class="sc-cell eagle"></i>Eagle or better</span><span><i class="sc-cell birdie"></i>Birdie</span><span><i class="sc-cell bogey"></i>Bogey</span><span><i class="sc-cell dbl"></i>Double bogey or worse</span></div>`;
    $('#scClose').onclick = () => m.close();
    $$('.sc-tab', m).forEach((b) => (b.onclick = () => { sel = Number(b.dataset.r); draw(); }));
  };
  draw();
}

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
  m.onclick = (e) => { if (e.target === m) m.close(); };
}
// ---------- More sheet ----------
const SHEET_ICON = {
  sidebet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3.5l2.5 5.2 5.5.8-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4-3.9 5.5-.8z"/></svg>',
  rules: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 3.5h9l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z"/><path d="M14 3.5V8h4.5M8.5 12.5h7M8.5 16h5"/></svg>',
  winners: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 4h8v5a4 4 0 0 1-8 0V4z"/><path d="M8 5.5H5.5A2.5 2.5 0 0 0 8 10M16 5.5h2.5A2.5 2.5 0 0 1 16 10"/><path d="M12 13v3M9 20h6M10.5 16h3l.5 4h-4z"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 3.5v2M12 18.5v2M4.9 7.8l1.7 1M17.4 15.2l1.7 1M4.9 16.2l1.7-1M17.4 8.8l1.7-1"/></svg>',
  theme: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="7.5"/><path d="M12 4.5a7.5 7.5 0 0 0 0 15z" fill="currentColor" stroke="none"/></svg>',
  login: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>',
};

function showMore(draft) {
  const m = $('#sheet');
  const who = me(draft);
  const base = `#/d/${draft.id}`;
  const theme = document.documentElement.dataset.theme || 'golf';
  const [bg] = who ? mgrColor(draft, who.managerId) : ['#888'];
  m.innerHTML = `<div class="grabber"></div>
    ${who
      ? `<div class="me-row"><span class="me-av" style="background:${bg}">${esc(who.name.slice(0, 1).toUpperCase())}</span>
          <div><div class="nm2">${esc(who.name)}</div><div class="tiny muted">Signed in on this device</div></div>
          <button class="btn sm" id="sheetSwitch" style="margin-left:auto">Switch</button></div>`
      : `<button class="srow" id="sheetLogin"><span class="ic">${SHEET_ICON.login}</span>Manager login<span class="chev">&rsaquo;</span></button>`}
    <h4>Tournament</h4>
    <a class="srow" href="${base}/sidebet"><span class="ic">${SHEET_ICON.sidebet}</span>Side bet<span class="chev">&rsaquo;</span></a>
    <a class="srow" href="${base}/rules"><span class="ic">${SHEET_ICON.rules}</span>Rules and payouts<span class="chev">&rsaquo;</span></a>
    <a class="srow" href="#/history"><span class="ic">${SHEET_ICON.winners}</span>Past winners<span class="chev">&rsaquo;</span></a>
    <h4>Settings</h4>
    <div class="srow"><span class="ic">${SHEET_ICON.theme}</span>Appearance
      <span class="seg2"><button data-theme-set="golf" class="${theme === 'golf' ? 'on' : ''}">Golf</button><button data-theme-set="arena" class="${theme === 'arena' ? 'on' : ''}">Arena</button></span></div>
    <a class="srow" href="#/admin"><span class="ic">${SHEET_ICON.admin}</span>Admin<span class="chev">&rsaquo;</span></a>`;
  m.showModal();
  // A link inside a dialog needs the dialog closed first, or the page changes behind it.
  $$('a.srow', m).forEach((a) => (a.onclick = () => m.close()));
  $$('[data-theme-set]', m).forEach((b) => (b.onclick = () => {
    applyTheme(b.dataset.themeSet);
    $$('[data-theme-set]', m).forEach((x) => x.classList.toggle('on', x === b));
  }));
  if ($('#sheetSwitch')) $('#sheetSwitch').onclick = () => { forgetMe(draft.id); m.close(); route(); };
  if ($('#sheetLogin')) $('#sheetLogin').onclick = () => { m.close(); identify(draft).then(() => route()); };
  m.onclick = (e) => { if (e.target === m) m.close(); };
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
  const draw = async () => {
    if (!$('#cutBody')) return;
    const c = await api('GET', `/draft/${draft.id}/cut`);
    const rule = c.rule || draft.settings.cut || { top: 65, ties: true };
    $('#cMeta').innerHTML = `<span class="pill ${c.final ? '' : 'live'}">${c.final ? 'Cut is final' : 'Projected'}</span>
      <span class="pill">Top ${rule.top}${rule.ties ? ' and ties' : ''}</span>
      ${c.fetchedAt ? `<span class="tiny muted">Updated ${new Date(c.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>` : ''}`;
    if (!c.available) {
      $('#cutBody').outerHTML = `<div id="cutBody" class="card pad muted">${esc(c.reason || 'No projection yet.')}</div>`;
      return;
    }
    const mgrRows = (c.managers || []).map((m) => `<tr>
        <td class="mgr">${mgrDot(draft, m.managerId)}${esc(m.manager)}</td>
        <td class="num"><b>${m.expected.toFixed(1)}</b><span class="muted tiny"> of ${m.golfers.length}</span></td>
        <td class="hide-sm"><div class="chips2">${m.golfers.map((g) => `<span class="gchip ${g.pct === null ? 'out' : g.pct >= 0.9 ? 'safe' : g.pct <= 0.1 ? 'gone' : 'bub'}">${esc(g.name.split(' ').slice(-1)[0])}<b>${g.pct === null ? '-' : pctTxt(g.pct)}</b></span>`).join('')}</div></td>
      </tr>`).join('');
    const managers = `<section class="card"><div class="pad" style="padding-bottom:6px"><h2 style="margin:0">${c.final ? 'Golfers through the cut' : 'Projected to survive the cut'}</h2>
      <p class="tiny muted" style="margin:4px 0 0">${c.final ? 'Out of each manager\'s 8 playing golfers.' : 'Expected number of each manager\'s 8 playing golfers to make the weekend.'}</p></div>
      <div class="table-wrap"><table><thead><tr><th>Manager</th><th class="num">${c.final ? 'Made cut' : 'Expected'}</th><th class="hide-sm">Golfers</th></tr></thead><tbody>${mgrRows}</tbody></table></div></section>`;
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
  guard(draw);
  if (draft.status !== 'final') every(() => draw().catch(() => {}), 60_000);
}

function renderField(draft) {
  let filter = 'all';
  let sort = { col: 'pos', dir: 1 };
  let search = '';
  let data = null;
  const mgrName = (id) => draft.managers.find((m) => m.id === id)?.name || '';
  app.innerHTML = `<div class="hero"><div><h1>Field</h1><div class="meta" id="fMeta"></div></div>
      <input id="fSearch" type="search" placeholder="Search golfers" autocomplete="off" style="min-width:0;width:220px;max-width:100%" /></div>
    <div class="chips" id="fChips"></div>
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

  function drawChips() {
    const counts = {};
    data.golfers.forEach((g) => { if (g.owner) counts[g.owner.managerId] = (counts[g.owner.managerId] || 0) + 1; });
    const chip = (id, label, style = '') => `<button type="button" class="fchip ${filter === id ? 'on' : ''}" data-f="${esc(id)}" style="${style}">${label}</button>`;
    $('#fChips').innerHTML = chip('all', `All <span>${data.golfers.length}</span>`) + chip('drafted', `Drafted <span>${data.golfers.filter((g) => g.owner).length}</span>`) + chip('undrafted', 'Undrafted')
      + draft.managers.map((m) => { const [bg, fg] = mgrColor(draft, m.id); return chip(m.id, `${esc(m.name)} <span>${counts[m.id] || 0}</span>`, `--c:${bg};--ct:${fg}`); }).join('');
    $$('.fchip').forEach((b) => (b.onclick = () => { filter = b.dataset.f; drawChips(); drawTable(); }));
  }

  function drawTable() {
    let rows = data.golfers.filter((g) => (filter === 'all' ? true : filter === 'drafted' ? g.owner : filter === 'undrafted' ? !g.owner : g.owner?.managerId === filter));
    if (search) rows = rows.filter((g) => g.name.toLowerCase().includes(search));
    const fn = sort.col.startsWith('r') && sort.col.length === 2 ? roundSort(Number(sort.col[1])) : sorters[sort.col];
    rows = [...rows].sort((a, b) => fn(a, b) * sort.dir);
    const th = (col, label, cls = '') => `<th class="sortable ${cls} ${sort.col === col ? 'sorted' : ''}" data-s="${col}">${label}${sort.col === col ? `<span class="arr">${sort.dir > 0 ? '&#9650;' : '&#9660;'}</span>` : ''}</th>`;
    const started = data.event?.state && data.event.state !== 'pre';
    $('#fTable').innerHTML = rows.length ? `<table class="field-table"><thead><tr>
        ${th('pos', 'Pos')}${th('mgr', 'Manager', 'hide-sm')}${th('player', 'Player')}${th('score', 'Score', 'c')}<th class="c hide-sm">Today</th><th class="c">Thru</th>
        ${[0, 1, 2, 3].map((i) => th(`r${i}`, `R${i + 1}`, 'c hide-sm')).join('')}${th('tot', 'Tot', 'num')}</tr></thead><tbody>
      ${rows.map((g) => {
        const o = g.owner;
        const [bg, fg] = o ? mgrColor(draft, o.managerId) : [];
        const mtag = o ? `<span class="mtag" style="background:${bg};color:${fg}">${esc(mgrName(o.managerId))}${o.subFor ? `<b title="Subbed in for ${esc(o.subFor)}">SUB</b>` : o.backup ? '<b>BU</b>' : ''}</span>` : '';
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

  const load = async () => {
    if (!$('#fTable')) return;
    data = await api('GET', `/draft/${draft.id}/field`);
    const st = data.event?.state;
    $('#fMeta').innerHTML = `<span class="pill ${st === 'in' ? 'live' : ''}">${st === 'in' ? 'Live' : st === 'post' ? 'Round complete' : 'Not started'}</span>
      ${data.event?.par ? `<span class="pill">Par ${data.event.par}</span>` : ''}
      ${data.fetchedAt ? `<span class="tiny muted">Updated ${new Date(data.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>` : ''}`;
    $('#fErr').innerHTML = data.error ? `<div class="notice bad" style="margin-bottom:12px">${esc(data.error)}</div>` : '';
    drawChips();
    drawTable();
  };
  guard(load);
  if (draft.status !== 'final') every(() => load().catch(() => {}), 60_000);
}

function renderRules(draft) {
  const s = draft.settings;
  const pay = (draft.payouts || []).filter((p) => p.place || p.prize);
  app.innerHTML = `<div class="rules card pad stack" style="padding:28px">
    <div style="text-align:center"><h1>Fantasy Golf Draft Rules</h1><p class="muted">${esc(draft.name)}</p>${draft.entryFee ? `<span class="fee">ENTRY FEE: ${esc(draft.entryFee)}</span>` : ''}</div>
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
    ${pay.length ? `<section><h2>Payout Structure</h2><div class="table-wrap"><table><thead><tr><th>Place</th><th>Prize</th></tr></thead><tbody>${pay.map((p) => `<tr><td>${esc(p.place)}</td><td>${esc(p.prize)}</td></tr>`).join('')}</tbody></table></div><p class="tiny muted">Payout structure is subject to change each tournament.</p></section>` : ''}
    ${draft.sideBet?.entry || draft.sideBet?.payout ? `<section><h2>Side Bet</h2><ul><li>Entry: ${esc(draft.sideBet.entry || '-')}. Payout: ${esc(draft.sideBet.payout || '-')}.</li><li>The manager whose single best backup golfer (rounds ${s.starters + 1} to ${s.rounds}) has the lowest score wins.</li><li>Ties go to the better second backup.</li></ul></section>` : ''}
  </div>`;
}

// ---------- history ----------
async function renderHistory() {
  const [{ winners }] = await Promise.all([api('GET', '/history'), loadIndex()]);
  const counts = {};
  winners.forEach((w) => String(w.winner || '').split('/').filter(Boolean).forEach((n) => (counts[n.replace('*', '')] = (counts[n.replace('*', '')] || 0) + 1)));
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const rows = [...winners].reverse();
  const archived = index.drafts.filter((d) => d.status === 'final');
  app.innerHTML = `<div class="hero"><div><h1>Past Winners</h1><div class="meta"><span class="pill">${winners.length} tournaments</span></div></div>${isAdmin() ? '<a class="btn sm" href="#/admin/winners">Edit</a>' : ''}</div>
    <div class="wins" style="margin-bottom:18px">${ranked.map(([n, c]) => `<div class="card w"><b>${c}</b>${esc(n)}</div>`).join('')}</div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Year</th><th>Tournament</th><th>Winner</th><th class="c">Draft pos</th><th>Runner-up</th><th class="c">Draft pos</th><th>Side bet</th></tr></thead><tbody>
    ${rows.map((w) => `<tr><td>${esc(w.year)}</td><td>${w.draftId ? `<a href="#/d/${esc(w.draftId)}/leaderboard">${esc(w.tournament)}</a>` : esc(w.tournament)}</td><td><b>${esc(w.winner || '')}</b></td><td class="c">${esc(w.winnerDraftPos ?? '-')}</td><td>${esc(w.runnerUp || '-')}</td><td class="c">${esc(w.runnerUpDraftPos ?? '-')}</td><td>${esc(w.sideBet || '-')}</td></tr>`).join('')}
    </tbody></table></div></div>
    ${archived.length ? `<h2 style="margin-top:24px">Tournaments in the app</h2><div class="card"><div class="table-wrap"><table><tbody>${archived.map((d) => `<tr><td><a href="#/d/${esc(d.id)}/leaderboard">${esc(d.name)}</a></td><td class="num"><a class="btn sm" href="#/d/${esc(d.id)}/draft">Draft board</a></td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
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

async function renderAdminHome() {
  await loadIndex();
  app.innerHTML = `<div class="hero"><div><h1>Admin</h1></div><div class="row"><a class="btn" href="#/admin/winners">Edit past winners</a><a class="btn primary" href="#/admin/new">Create a new draft</a><button class="btn sm" id="logout">Log out</button></div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Tournament</th><th>Status</th><th></th><th></th></tr></thead><tbody>
    ${index.drafts.map((d) => `<tr><td><b>${esc(d.name)}</b>${d.id === index.currentId ? ' <span class="pill good">Home page</span>' : ''}</td><td>${statusLabel[d.status]}</td>
      <td class="num">${d.id === index.currentId ? '' : `<button class="btn sm" data-current="${esc(d.id)}">Show on home page</button>`}</td>
      <td class="num"><a class="btn sm primary" href="#/admin/${esc(d.id)}">Manage</a></td></tr>`).join('') || '<tr><td class="muted">No drafts yet.</td></tr>'}
    </tbody></table></div></div>
    <div class="admin-grid" style="margin-top:16px">
      <section class="card" id="peopleCard"><div class="pad" style="padding-bottom:6px"><h2 style="margin:0">Managers and PINs</h2>
        <p class="tiny muted" style="margin:4px 0 0">A PIN belongs to the person and works in every tournament. Managers can change their own from the Draft Room. Too many wrong tries locks them out until you unlock them here.</p></div>
        <div id="peopleBody" class="loading" style="padding:24px 0">Loading...</div></section>
      <section class="card pad stack" id="backupCard"><h2 style="margin:0">Backup</h2><div id="backupBody" class="muted small">Loading...</div></section>
    </div>`;
  $('#logout').onclick = () => { store.del('adminToken'); route(); };
  $$('[data-current]').forEach((b) => (b.onclick = () => guard(async () => { await api('POST', '/admin/current', { id: b.dataset.current }); renderAdminHome(); })));
  drawPeople().catch((e) => { $('#peopleBody').outerHTML = `<div class="pad notice bad">${esc(e.message)}</div>`; });
  drawBackup().catch((e) => { $('#backupBody').innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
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
  $('#peopleBody').outerHTML = `<div id="peopleBody"><div class="people-list">
    ${people.map((p) => `<div class="person ${p.locked ? 'locked' : ''}">
      <div class="pinfo"><div class="row" style="gap:8px"><b>${esc(p.name)}</b>${status(p)}</div><div class="tiny muted">${esc(sub(p))}</div></div>
      <div class="pact">
        ${p.locked || p.failed ? `<button class="btn sm accent" data-unlock="${esc(p.name)}">Unlock</button>` : ''}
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
        <label class="field">Tournament<select name="major">${meta.majors.map((m) => `<option>${esc(m)}</option>`).join('')}</select></label>
      </div>
      <label class="field">Display name (optional)<input name="name" placeholder="e.g. ${year} The Masters" /></label>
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
      <p class="tiny muted">Each manager uses their PIN to make picks. 6 to 9 is typical.</p>
      <div id="mgrs" class="stack"></div>
      <button type="button" class="btn sm" id="addMgr">Add manager</button>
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
      </div>
      <button class="btn primary" style="justify-content:center">Create draft</button>
    </section>
  </form>`;
  const drawM = () => {
    $('#mgrs').innerHTML = managerRows(managers);
    $$('[data-rm]').forEach((b) => (b.onclick = () => { syncM(); managers.splice(Number(b.dataset.rm), 1); drawM(); }));
  };
  const syncM = () => { managers = $$('.mgr-row').map((r) => ({ name: $('[name=mname]', r).value, pin: $('[name=mpin]', r).value })); };
  drawM();
  $('#addMgr').onclick = () => { syncM(); managers.push({ name: '' }); drawM(); };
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
        year: f.year.value, major: f.major.value, name: f.name.value || `${f.year.value} ${f.major.value}`, eventInput: f.eventInput.value,
        entryFee: f.entryFee.value, payouts: [0, 1, 2].map((i) => ({ place: f[`place${i}`].value, prize: f[`prize${i}`].value })),
        sideBet: { entry: f.sbEntry.value, payout: f.sbPayout.value },
        settings: { rounds: f.rounds.value, starters: f.starters.value, counting: f.counting.value, penalty: f.penalty.value, par: f.par.value, cut: { top: f.cutTop.value, ties: f.cutTies.checked } },
        managers: managers.filter((m) => m.name.trim()),
      });
      toast('Draft created');
      await loadIndex();
      go(`#/admin/${d.id}`);
    });
  };
}

async function renderManage(id) {
  let d = await api('GET', `/admin/draft/${id}`);
  const refresh = async () => { d = await api('GET', `/admin/draft/${id}`); draw(); };
  const act = (path, body, msg) => guard(async () => { d = await api('POST', `/admin/draft/${id}/${path}`, body); if (msg) toast(msg); draw(); });

  function draw() {
    const locked = d.picks.length > 0;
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
        <p class="tiny muted">Leave PIN blank to keep the current one. A PIN typed here changes it for that person in every tournament. Unlock or clear PINs from the Admin home page.${locked ? ' Managers cannot be added or removed after picks are made.' : ''}</p>
        <div id="mgrs" class="stack">${managerRows(d.managers)}</div>
        <div class="row">${locked ? '' : '<button class="btn sm" id="addMgr">Add manager</button>'}<button class="btn sm primary" id="saveMgrs">Save managers</button></div>
      </section>

      <section class="card pad stack"><h2>3. Draft order</h2>
        <ul class="order-list">${d.order.map((mid, i) => `<li><span class="n">${i + 1}</span><span class="grow">${esc(mgrName(d, mid))}</span>${locked ? '' : `<button class="btn sm" data-up="${i}" ${i ? '' : 'disabled'}>&uarr;</button><button class="btn sm" data-down="${i}" ${i < d.order.length - 1 ? '' : 'disabled'}>&darr;</button>`}</li>`).join('')}</ul>
        ${locked ? '<p class="tiny muted">Locked because picks have been made.</p>' : '<button class="btn primary" id="rand">Randomize order</button>'}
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
          <div class="grid-form"><label class="field">Golfers who play<input name="starters" type="number" value="${d.settings.starters}" /></label><label class="field">Scores that count<input name="counting" type="number" value="${d.settings.counting}" /></label><label class="field">Missed round score<input name="penalty" type="number" value="${d.settings.penalty}" /></label><label class="field">Par<input name="par" type="number" value="${d.settings.par || ''}" placeholder="auto" /></label>
          <label class="field">Cut: top<input name="cutTop" type="number" min="1" value="${d.settings.cut?.top ?? 65}" /></label>
          <label class="field" style="justify-content:flex-end"><span class="row" style="gap:6px"><input name="cutTies" type="checkbox" ${d.settings.cut?.ties !== false ? 'checked' : ''} /> and ties</span></label></div>
          <button class="btn sm primary">Save details</button>
        </form>
      </section>
    </div>`;
    bind();
  }

  function bind() {
    const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };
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
    on('#rand', () => act('order', { randomize: true }, 'Order randomized'));
    $$('[data-up],[data-down]').forEach((b) => (b.onclick = () => {
      const i = Number(b.dataset.up ?? b.dataset.down);
      const j = b.dataset.up !== undefined ? i - 1 : i + 1;
      const o = [...d.order];
      [o[i], o[j]] = [o[j], o[i]];
      act('order', { order: o });
    }));
    const collect = () => $$('.mgr-row').map((r, i) => ({ id: d.managers[i]?.id, name: $('[name=mname]', r).value, pin: $('[name=mpin]', r).value }));
    on('#addMgr', () => {
      const n = $$('.mgr-row').length;
      $('#mgrs').insertAdjacentHTML('beforeend', managerRows([{ name: '' }]).replace('data-i="0"', `data-i="${n}"`).replace('Manager 1', `Manager ${n + 1}`).replace(/data-rm="0"[^>]*>&times;/, 'disabled>&times;'));
      $$('.mgr-row input[name=mname]').pop().focus();
    });
    $$('[data-rm]').forEach((b) => (b.onclick = () => { const cur = collect(); cur.splice(Number(b.dataset.rm), 1); act('managers', { managers: cur }, 'Manager removed'); }));
    on('#saveMgrs', () => act('managers', { managers: collect() }, 'Managers saved'));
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
    $('#details').onsubmit = (e) => {
      e.preventDefault();
      const f = e.target;
      act('settings', {
        name: f.name.value, year: f.year.value, entryFee: f.entryFee.value,
        payouts: (d.payouts || []).map((_, i) => ({ place: f[`place${i}`].value, prize: f[`prize${i}`].value })),
        sideBet: { entry: f.sbEntry.value, payout: f.sbPayout.value },
        settings: { rounds: d.settings.rounds, starters: f.starters.value, counting: f.counting.value, penalty: f.penalty.value, par: f.par.value, cut: { top: f.cutTop.value, ties: f.cutTies.checked } },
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
