// ==UserScript==
// @name         Torn Mugger Watch
// @namespace    torn.muggerwatch
// @version      2.3.0
// @description  Trip safety for Torn: follows known muggers by country, checks your cash and blood bags before you fly, and shows which muggers you can beat with FFScouter. PC and Torn PDA. Read-only: every attack is your own tap.
// @match        https://www.torn.com/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      ffscouter.com
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/mugger-watch.user.js
// @downloadURL  https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/mugger-watch.user.js
// ==/UserScript==

/*
 * What it does: reads player and account data from api.torn.com with your own key, and shows it.
 * If you connect FFScouter, it also asks ffscouter.com how hard each player is to beat (FFScouter API 1.26.0).
 * What it never does: click, buy, travel, attack, or request torn.com pages. An attack link opens only when you tap it.
 * Your keys and lists stay on this device. Your Torn key goes only to api.torn.com, unless you choose to use it for FFScouter too.
 * ffscouter.com gets its key and the player IDs on your list, and only after you connect it.
 */
(function () {
  'use strict';
  const V = '2.3.0';
  // Tampermonkey gives a script with permissions its own window. The flag sits on the page's, so two copies see each other.
  const PAGE = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const size = function (v) { return String(v).split('.').reduce(function (a, n) { return a * 1000 + (Number(n) || 0); }, 0); };
  if (PAGE.__muggerWatch2) {
    if (size(PAGE.__muggerWatch2) < size(V)) box('Mugger Watch ' + PAGE.__muggerWatch2 + ' is still installed, so version ' + V + ' can\u2019t start. Delete the old one, then reload this page.');
    return;
  }
  PAGE.__muggerWatch2 = V;

  // Any unexpected problem shows on the page, so one screenshot is enough to fix it.
  function boom(where, e) {
    try { console.error('[Mugger Watch ' + V + '] ' + where, e); } catch (x) { /* no console */ }
    box('Mugger Watch ' + V + ' hit a problem (' + where + '): ' + String((e && e.message) || e).slice(0, 240) + '. Screenshot this and send it to Claude.');
  }
  function box(text) {
    if (!document.body || document.querySelector('.mugw2-boom')) return;
    const d = document.createElement('div'), b = document.createElement('button');
    d.className = 'mugw2-boom';
    d.setAttribute('role', 'alert');
    d.setAttribute('style', 'position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483646;background:#4a1010;color:#fff;font:14px/1.45 Arial,sans-serif;padding:12px 56px 12px 14px;border-radius:10px;text-align:left');
    d.textContent = text;
    b.textContent = 'OK';
    b.setAttribute('style', 'position:absolute;top:8px;right:8px;min-height:36px;padding:0 10px;border:0;border-radius:6px;background:#fff;color:#4a1010;font:bold 14px Arial,sans-serif');
    b.onclick = function () { d.remove(); };
    d.appendChild(b);
    document.body.appendChild(d);
  }
  try { start(); } catch (e) { boom('start', e); }

  function start() {
  // Torn PDA swaps this text for your key. On PC you paste a key in Settings.
  const PDA_KEY = '###PDA-APIKEY###';
  const API = 'https://api.torn.com/v2';
  const CFG = 'mugw2_cfg', STATE = 'mugw2_state', STATS = 'mugw2_stats', QUEUE = 'mugw2_queue', ITEMS = 'mugw2_items', LOCK = 'mugw2_lock', SCORES = 'mugw2_ff';
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const SMALL = 10e6; // under $10m in 30 days counts as not mugging
  const FAST = 0.72;  // travel book (25% off) and Torn's 3% variance: the shortest a flight can be
  const RICH = 2e6;   // with less than this on you there is little to steal
  const EVEN = 3.67;  // a fair fight score is 1 + 8/3 x (their stats score / yours), so this is an equal fight

  // One-way minutes from wiki.torn.com/wiki/Travel: [standard, airstrip, private, business]
  const ROUTES = {
    'Japan': [213, 149, 107, 64], 'China': [229, 160, 114, 69], 'UAE': [257, 180, 128, 77],
    'South Africa': [282, 197, 141, 85], 'Switzerland': [166, 116, 83, 50], 'Argentina': [158, 111, 79, 47],
    'United Kingdom': [151, 106, 75, 45], 'Hawaii': [127, 89, 63, 38], 'Canada': [39, 27, 19, 12],
    'Cayman Islands': [33, 23, 17, 10], 'Mexico': [24, 17, 12, 7],
  };
  const LANDS = Object.keys(ROUTES);
  const the = function (c) { return (c === 'UAE' || c === 'United Kingdom' || c === 'Cayman Islands' ? 'the ' : '') + c; };
  // Status text uses adjectives for hospitals, e.g. "In a Japanese hospital".
  const NAMES = [
    ['Mexico', 'mexic(?:o|an)'], ['Cayman Islands', 'cayman\\w*(?: islands?)?'], ['Canada', 'canad(?:a|ian)'],
    ['Hawaii', 'hawaii(?:an)?'], ['United Kingdom', 'united kingdom|uk|brit(?:ain|ish)'],
    ['Argentina', 'argentin\\w*'], ['Switzerland', 'switzerland|swiss'], ['Japan', 'japan(?:ese)?'],
    ['China', 'chin(?:a|ese)'], ['UAE', 'uae|emirat\\w*|united arab emirates'], ['South Africa', 'south africa\\w*'],
  ].map(function (n) { return [n[0], new RegExp('\\b(?:' + n[1] + ')\\b', 'i')]; });

  // Torn returns at most 10 of these a call, so three short routes (Canada, Mexico, Hawaii) are left out.
  const TRIPS = { japtravel: 'Japan', uaetravel: 'UAE', switravel: 'Switzerland', satravel: 'South Africa', argtravel: 'Argentina', uktravel: 'United Kingdom', chitravel: 'China', caytravel: 'Cayman Islands' };
  const ASK = ['moneymugged', 'attackswonabroad'].concat(Object.keys(TRIPS)).join(',');

  const BAGS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const FROM = { mine: 'they mugged you', top: 'big mugger in early 2026', ids: 'added by you', page: 'found on a page', fac: 'found in a faction check', enemy: 'on your enemies list' };

  // The 250 players who mugged the most from January to March 2026, by Glasnost [1844049], stats.glasnost.dev/2026q1
  const TOP = '1618610,1000524,1395147,2471842,3452107,674469,8491,2549859,422812,1953860,3342314,1441750,2695126,692756,280841,1352251,2190940,2561128,2545616,671176,2697208,569589,1580562,1389080,1994581,1763498,2270331,3108944,2057854,3186779,2192688,552462,1545819,2672297,1690243,2685588,1762008,531427,575944,2166235,924001,1901987,2803301,2737756,204836,2439422,2727592,3384920,1616859,2104424,645656,2187764,3452621,2737541,1606156,2546369,318855,2067364,282802,3162586,3508574,165392,283351,2049725,390615,2698166,1694752,2807164,1266413,2402357,1145056,3692871,2010062,2054969,2733267,2774613,3549321,455068,3223482,473700,2807682,3644250,3866445,2830707,1439845,3904141,2724783,1483137,3333632,2658357,3404836,874064,3928653,239119,1758760,1874738,2551155,2442882,1974447,2807954,179208,453406,3946265,439132,2049985,343124,3711610,1631809,2173250,2274960,1977555,3444778,2628768,3818904,1835702,2809861,2058388,2411345,3031314,2795815,1726603,3387423,2032117,3789655,1740695,2600347,3163623,56713,84976,1631210,3191064,2662150,484640,3214737,2598803,921891,1262874,3054822,511272,2632240,2041946,2195501,2792949,567,3570441,2098596,3378701,2683621,2905417,2873277,1927218,2190956,1952482,2837805,3938735,1829029,2646829,2620969,3182393,732810,3133930,3309011,1694852,3340978,3709924,3453365,216599,2031063,2154118,2042404,2616736,2208584,1879587,30576,141605,3426956,3335859,1600795,4111089,1961575,1712182,1868288,2507934,2803473,163596,3275003,1161626,3818328,2043829,2620167,3369777,485219,2131542,2499383,3144254,2777650,2797339,1943686,2562154,182780,2877964,2930086,2220919,3166143,1895124,48911,834584,1320165,3459156,2487783,1097729,3696648,1966294,3923153,2318723,988984,2029956,3576969,2127595,2448054,3161231,2029519,1507037,3054747,2216464,2650329,2093611,1950421,2562613,944731,710249,1521545,4012935,926175,1014409,1513571,2430598,21666,3846613,1644491,2665845,3637232,2012173,2585382,2168140,2946047,2870610,2275570,3848238,509388';

  /* ---------- storage ---------- */
  const CFG0 = { key: '', list: {}, skip: {}, country: 'Japan', buy: {}, spare: 5, perMin: 40, sound: true, on: true, big: 50, en: 100, ab: 5, tags: ['Buy mugger', 'Overseas'], ff: false, ffKey: '', ffMax: 3, al: true, soft: false, auto: true, lock: true, onProf: true, onLists: true, open: {} };
  const STATE0 = { me: null, ppl: {}, last: 0, hold: 0, err: '', lv: 0, alerts: {}, banner: '', ping: 0, mute: 0 };
  const mem = {};
  let rev = 0;
  function load(k, base) {
    let raw = '';
    try { raw = localStorage.getItem(k) || ''; } catch (e) { raw = mem[k] ? mem[k].raw : ''; }
    if (!mem[k] || mem[k].raw !== raw) {
      let v = {};
      try { v = raw ? JSON.parse(raw) : {}; } catch (e) { v = {}; }
      mem[k] = { raw: raw, v: v };
      rev++;
    }
    return Object.assign({}, base ? JSON.parse(base) : null, mem[k].v);
  }
  function save(k, v) {
    const raw = JSON.stringify(v);
    mem[k] = { raw: raw, v: v };
    rev++;
    try { localStorage.setItem(k, raw); } catch (e) { /* full: this tab still works from memory */ }
    return v;
  }
  const CFG0S = JSON.stringify(CFG0), STATE0S = JSON.stringify(STATE0), SCORES0S = JSON.stringify({ p: {}, at: 0, hold: 0, err: '', stop: 0 }), QUEUE0S = JSON.stringify({ items: [], total: 0, done: 0, added: 0, skipped: 0 });
  const getCfg = function () { return load(CFG, CFG0S); };
  const getState = function () { return load(STATE, STATE0S); };
  const getStats = function () { return load(STATS); };
  const getQueue = function () { return load(QUEUE, QUEUE0S); };
  const getScores = function () { return load(SCORES, SCORES0S); };
  function editCfg(fn) { const c = getCfg(); fn(c); save(CFG, c); keep(); return c; }
  function editState(fn) { const s = getState(); fn(s); return save(STATE, s); }
  function editStats(fn) { const s = getStats(); fn(s); return save(STATS, s); }
  function editQueue(fn) { const q = getQueue(); fn(q); return save(QUEUE, q); }
  function editScores(fn) { const s = getScores(); fn(s); return save(SCORES, s); }

  // Torn PDA can wipe page storage when the browser cache is cleared, so the list is also kept in the app's own storage.
  const vault = typeof PDA_storage !== 'undefined' ? PDA_storage : null;
  let keepT = 0;
  function keep() {
    if (!vault) return;
    clearTimeout(keepT);
    keepT = setTimeout(function () { try { Promise.resolve(vault.set('cfg', getCfg())).catch(function () {}); } catch (e) { /* not available */ } }, 1500);
  }
  async function restore() {
    let has = null;
    try { has = localStorage.getItem(CFG); } catch (e) { return; }
    if (has) return;
    if (vault) {
      try { const c = await vault.get('cfg', null); if (c && c.list) { save(CFG, Object.assign(JSON.parse(CFG0S), c)); return; } } catch (e) { /* first run */ }
    }
    // First run: bring over the list from version 1.0
    let old = null;
    try { old = JSON.parse(localStorage.getItem('mugw_cfg')); } catch (e) { old = null; }
    if (!old) return;
    editCfg(function (c) {
      c.key = old.key || ''; c.country = ROUTES[old.country] ? old.country : 'Japan';
      (old.list || []).forEach(function (x) { c.list[x.id] = { n: x.name || '', t: c.tags.indexOf(x.tag) >= 0 ? [x.tag] : [], s: 'ids', d: Date.now() }; });
    });
  }

  /* ---------- helpers ---------- */
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  const sec = function () { return Math.floor(Date.now() / 1000); };
  const esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  const tct = function (ms) { return new Date(ms).toISOString().slice(11, 16); };
  const day = function (ms) { const d = new Date(ms); return d.getUTCDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]; };
  const num = function (n) { return Number(n || 0).toLocaleString('en-US'); };
  const some = function (n, one, many) { return num(n) + ' ' + (n === 1 ? one : many || one + 's'); };
  function ago(ms) {
    const m = Math.max(0, Math.round((Date.now() - ms) / MIN));
    return m < 1 ? 'just now' : m < 90 ? m + 'm ago' : m < 2880 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
  }
  function money(n) {
    const a = Math.abs(n);
    return (n < 0 ? '-$' : '$') + (a >= 1e9 ? (a / 1e9).toFixed(a >= 1e10 ? 0 : 1) + 'b' : a >= 1e8 ? Math.round(a / 1e6) + 'm' : a >= 1e6 ? (a / 1e6).toFixed(1) + 'm' : a >= 1e4 ? Math.round(a / 1e3) + 'k' : num(Math.round(a)));
  }
  const myKey = function () { return getCfg().key || (PDA_KEY.charAt(0) === '#' ? '' : PDA_KEY); };
  const at = function (re) { return re.test(location.pathname + location.search); };
  const onTravel = function () { return at(/[?&]sid=travel\b/i); };
  const onPeople = function () { return at(/[?&]page=people\b/i); };
  const onHome = function () { return at(/^\/(index\.php)?($|\?)/); };
  const onLists = function () { return onPeople() || at(/[?&]sid=(UserList|bounties)\b/i) || at(/^\/bounties\.php/) || at(/^\/factions\.php\?.*step=profile/); };
  const fresh = function () { return { timestamp: sec() }; }; // asks Torn for a new answer, not its 30-second copy
  function idsIn(text) {
    const strong = [], re = /(?:XID=|\[)(\d{1,8})(?!\d)/gi;
    let m;
    while ((m = re.exec(text))) strong.push(m[1]);
    const all = strong.length ? strong : (text.match(/(?:^|[\s,;])\d{1,8}(?=$|[\s,;])/g) || []).map(function (x) { return x.replace(/\D/g, ''); });
    return all.filter(function (x, i) { return Number(x) > 0 && all.indexOf(x) === i; });
  }

  // -> {k: here|out|back|hosp|home|away, c: country}
  function parseStatus(st) {
    const state = String((st && st.state) || '').toLowerCase(), text = String((st && st.description) || '');
    const find = function (t) { const m = NAMES.filter(function (n) { return n[1].test(t); })[0]; return m ? m[0] : ''; };
    if (state === 'traveling') {
      if (/\bto torn\b|\breturn/i.test(text)) return { k: 'back', c: find(text) };
      const to = text.match(/\bto\s+(.+)$/i);
      return { k: 'out', c: find(to ? to[1] : text) };
    }
    if (state === 'abroad') return { k: 'here', c: find(text) };
    if (state === 'hospital') return { k: 'hosp', c: find(text) };
    if (state === 'okay') return { k: 'home', c: '' };
    return { k: 'away', c: '' };
  }

  /* ---------- API ---------- */
  // These codes mean "Torn refused this one request", not "something is wrong with the key or connection".
  const OWN = { 4: 1, 6: 1, 7: 1, 16: 1, 19: 1, 21: 1, 22: 1, 23: 1, 24: 1, 25: 1, 26: 1, 27: 1 };
  function apiError(code, msg) { const e = new Error(msg); e.code = code; e.own = !!OWN[code]; return e; }
  const within = function (p, ms) { return Promise.race([p, new Promise(function (ok, no) { setTimeout(function () { no(new Error('timeout')); }, ms); })]); };
  async function get(url) {
    if (typeof PDA_httpGet === 'function') {
      try { return (await within(PDA_httpGet(url), 25000)).responseText; } catch (e) { /* try the browser way */ }
    }
    return within(fetch(url, { credentials: 'omit' }).then(function (r) { return r.text(); }), 25000);
  }
  const link = function (base, q) { return base + '?' + Object.keys(q).map(function (k) { return k + '=' + encodeURIComponent(q[k]); }).join('&'); };
  async function call(path, params) {
    const key = myKey();
    if (!key) throw apiError(1, 'No API key');
    let d;
    try { d = JSON.parse(await get(link(API + path, Object.assign({}, params, { comment: 'MuggerWatch', key: key })))); }
    catch (e) { throw apiError(-1, 'Could not reach the Torn API. Trying again.'); }
    if (d && d.error) throw apiError(d.error.code, d.error.error);
    return d;
  }
  // One request at a time, at one shared pace across tabs and page loads.
  let gate = Promise.resolve();
  function paced(path, params) {
    const run = gate.then(function () { return send(path, params); });
    gate = run.catch(function () {});
    return run;
  }
  async function send(path, params) {
    for (;;) {
      const s = getState(), now = Date.now(), last = s.last > now ? 0 : s.last;
      const wait = Math.max(last + MIN / getCfg().perMin, Math.min(s.hold, now + 5 * MIN)) - now;
      if (wait <= 0) break;
      await sleep(Math.min(wait, 1000));
    }
    editState(function (s) { s.last = Date.now(); });
    try {
      const d = await call(path, params);
      if (getState().err) editState(function (s) { s.err = ''; });
      return d;
    } catch (e) {
      if (e.own) throw e;
      editState(function (s) {
        s.err = e.code > 0 ? 'Torn says: ' + e.message + ' (code ' + e.code + ')' : e.message;
        s.hold = Date.now() + (e.code === 5 ? MIN : e.code === 8 ? 5 * MIN : 20000);
      });
      // Repeated bad keys can get an IP blocked, so stop until you act.
      if ([1, 2, 10, 13, 18].indexOf(e.code) >= 0) editCfg(function (c) { c.on = false; });
      throw e;
    }
  }

  /* ---------- FFScouter ---------- */
  // Stat estimates from ffscouter.com, run by Glasnost [1844049]. Nothing is sent there until you connect it.
  // One request covers up to 200 players, and an answer is kept for an hour, as its API guide asks.
  const FF = 'https://ffscouter.com/api/v1';
  const UNKNOWN = 'FFScouter doesn\u2019t know this key. Paste the one your FF Scouter script uses, or sign up with this one on ffscouter.com.';
  function far(url) {
    if (typeof PDA_httpGet === 'function' || typeof GM_xmlhttpRequest !== 'function') return get(url);
    return within(new Promise(function (ok, no) {
      const bad = function () { no(new Error('network')); };
      GM_xmlhttpRequest({ method: 'GET', url: url, anonymous: true, timeout: 25000, onload: function (r) { ok(r.responseText); }, onerror: bad, ontimeout: bad, onabort: bad });
    }), 26000);
  }
  async function scout(path, q) {
    let d = null;
    try { d = JSON.parse(await far(link(FF + path, q))); } catch (e) { throw apiError(-1, 'Could not reach FFScouter.'); }
    if (d && d.code && d.error) {
      const torn = d.source === 'torn', e = apiError(d.code, d.code === 6 ? UNKNOWN : (torn ? 'Torn refused your FFScouter key: ' : 'FFScouter says: ') + String(d.error).slice(0, 160));
      e.wait = (d.retry_after_seconds || 300) * 1000;
      // Asking again with a refused key changes nothing, so stop until you act.
      e.stop = (torn ? [1, 2, 10, 13, 16, 18].indexOf(d.torn_code) : [1, 2, 6, 4010, 4011].indexOf(d.code)) >= 0;
      throw e;
    }
    return d;
  }
  // -> [colour, words, score, estimated stats, when they were estimated], or null without an answer
  function odds(id, c, f) {
    const e = c.ff && f ? f.p[id] : null;
    if (!e) return null;
    const v = e[0], k = !v ? 'q' : v <= c.ffMax ? 'ok' : v <= EVEN ? 'warn' : 'bad';
    return [k, { q: 'No estimate', ok: 'Can beat', warn: 'Risky', bad: 'Too strong' }[k], v, e[1], e[2] * 1000];
  }
  const beats = function (id, c, f) { const o = odds(id, c, f); return !!o && o[0] === 'ok'; };
  const unscored = function (ids) { const p = getScores().p, now = Date.now(); return ids.filter(function (id) { return !p[id] || now - p[id][3] > HOUR; }); };
  async function ask(ids) {
    const c = getCfg(), want = c.ff ? unscored(ids || Object.keys(c.list)).slice(0, 200) : [];
    if (!want.length) return;
    editScores(function (s) { s.at = Date.now(); });
    try {
      const d = await scout('/get-stats', { key: c.ffKey || myKey(), targets: want.join(',') }), got = {};
      if (!Array.isArray(d)) throw apiError(-1, 'FFScouter sent something unexpected.');
      d.forEach(function (r) { if (r && r.fair_fight > 0 && r.bs_estimate > 0) got[r.player_id] = r; });
      const list = getCfg().list, now = Date.now();
      if (!getCfg().ff) return; // disconnected in the meantime
      // A new sign-up waits up to five minutes for its first scores, so an answer without any is asked again soon.
      const at1 = want.length > 2 && !Object.keys(got).length ? now - HOUR + 5 * MIN : now;
      editScores(function (s) {
        want.forEach(function (id) { const r = got[id]; s.p[id] = r ? [Number(r.fair_fight), String(r.bs_estimate_human || ''), Number(r.last_updated) || 0, at1] : [0, '', 0, at1]; });
        Object.keys(s.p).forEach(function (id) { if (!list[id] && now - s.p[id][3] > DAY) delete s.p[id]; });
        s.err = ''; s.hold = 0; s.stop = 0;
      });
    } catch (e) {
      if (e.code === undefined) boom('FFScouter', e);
      editScores(function (s) { s.err = e.message; s.hold = Date.now() + (e.wait || MIN); s.stop = e.stop ? 1 : 0; });
    }
  }
  let line1 = Promise.resolve(), asking = 0;
  function scores(ids) { // one request at a time
    asking++;
    line1 = line1.then(function () { return ask(ids); }).then(function () { asking--; });
    return line1;
  }
  function scoresDue() {
    const c = getCfg(), s = getScores(), now = Date.now();
    if (!c.ff || asking || s.stop || (now < s.hold && s.hold - now < HOUR)) return false;
    const phase = situation(c, getState()).phase, n = active() || phase === 'out' || phase === 'abroad' ? unscored(Object.keys(c.list)).length : 0;
    return n > 0 && !(now >= s.at && now - s.at < (n > 150 ? 2000 : 15000)); // players added one by one wait for each other
  }
  async function connect(key) {
    tell('Asking FFScouter\u2026');
    try {
      const d = await scout('/check-key', { key: key || myKey() });
      if (!d || !d.is_registered) { tell(UNKNOWN); return; }
      if (d.policy_update_required) { tell('FFScouter has new terms. Accept them on ffscouter.com, then connect again.'); return; }
    } catch (e) { if (e.code === undefined) boom('FFScouter', e); else tell(e.message); return; }
    editCfg(function (c) { c.ff = true; c.ffKey = key; });
    save(SCORES, JSON.parse(SCORES0S));
    for (let i = 0; i < 10 && !getScores().err && unscored(Object.keys(getCfg().list)).length; i++) await scores();
    const c = getCfg(), f = getScores(), ids = Object.keys(c.list), can = ids.filter(function (id) { return beats(id, c, f); }).length;
    msg = f.err ? 'FFScouter is connected, but the scores didn\u2019t load. ' + f.err : 'FFScouter is connected. ' + (ids.length ? 'You can beat ' + num(can) + ' of the ' + some(ids.length, 'mugger') + ' on your list.' : 'Now open Find to fill your list.');
    if (dash) setTab(tab);
  }

  /* ---------- what we know about a player ---------- */
  function record(s, id, u, f) {
    const now = Date.now(), old = s.ppl[id] || {}, p = parseStatus(u.status), la = u.last_action, seen = old.seen || [];
    const n = {
      k: p.k, c: p.c, at: now, f: f || u.faction_id || 0,
      u: (u.status.until || 0) * 1000, pl: u.status.plane_image_type || '',
      a: la ? la.status : '', aa: la ? la.timestamp * 1000 : 0,
      g: p.k === 'out' ? old.g || 0 : now, // last time we saw them not flying out
      fl: p.k !== 'out' ? 0 : old.k === 'out' && old.c === p.c ? old.fl : now, // first time we saw this flight
      seen: seen,
    };
    if (p.c && (p.k === 'here' || p.k === 'hosp')) {
      if (seen[0] && seen[0][0] === p.c && now - seen[0][2] < 3 * HOUR) seen[0][2] = now;
      else n.seen = [[p.c, now, now]].concat(seen).slice(0, 10);
    }
    s.ppl[id] = n;
  }
  function rename(found) {
    const c = getCfg(), diff = Object.keys(found).filter(function (id) { return found[id] && c.list[id] && c.list[id].n !== found[id]; });
    if (diff.length) editCfg(function (k) { diff.forEach(function (id) { k.list[id].n = found[id]; }); });
  }
  // Torn does not publish other players' landing times, so this is a window, not a promise.
  function win(p) {
    const r = ROUTES[p.c];
    if (!r) return null;
    const m = p.pl === 'light_aircraft' ? [r[1], r[1]] : p.pl === 'private_jet' ? [r[2], r[2]] : [r[3], r[0]];
    return { from: p.g ? p.g + m[0] * MIN * FAST : 0, to: p.fl + m[1] * MIN * 1.03 };
  }
  const quick = function (c) { return ROUTES[c] ? ROUTES[c][3] * MIN * FAST : 0; };
  // The earliest this player could possibly be in a country, from when and where we last saw them.
  function soonest(p, to) {
    if (!p || !p.at) return 0;
    if (p.k === 'bad') return Infinity;
    if (p.c === to && (p.k === 'here' || p.k === 'hosp')) return p.at;
    if (p.c === to && p.k === 'out') return Math.max(win(p).from, p.at);
    return p.at + (p.k === 'back' || !p.c ? 0 : quick(p.c)) + quick(to);
  }
  const awake = function (p) { return !!p.a && (p.a !== 'Offline' || Date.now() - p.aa < 30 * MIN); };
  const threat = function (p, to) { return !!p && !!to && p.c === to && (p.k === 'here' || p.k === 'out' || p.k === 'hosp'); };

  // Where you could attack someone: '' is Torn. Abroad, Torn hides players who have been offline for a week.
  const spot = function (sit) { return sit.phase === 'home' || sit.phase === 'back' ? '' : sit.to; };
  const beside = function (p, land) { return !!p && (land ? p.k === 'here' && p.c === land && (!p.aa || Date.now() - p.aa < 7 * DAY) : p.k === 'home'); };
  const coming = function (p, land) { return !!p && ((p.k === 'hosp' && p.c === land) || (land ? p.k === 'out' && p.c === land : p.k === 'back')); };
  const canHit = function (sit) { return sit.me.k === 'home' || sit.me.k === 'here'; };

  function situation(c, s) {
    const me = s.me || { k: 'home', c: '' }, abroad = me.k === 'here' || (me.k === 'hosp' && !!me.c), out = me.k === 'out';
    return { me: me, to: ((abroad || out) && me.c) || c.country, phase: abroad ? 'abroad' : out ? 'out' : me.k === 'back' ? 'back' : 'home' };
  }
  function danger(c, s, sit) {
    const r = { here: [], out: [], hosp: [], up: 0, wait: 0, clear: Infinity, n: 0 };
    Object.keys(c.list).forEach(function (id) {
      const p = s.ppl[id];
      r.n++;
      if (!p) { r.wait++; return; }
      if (threat(p, sit.to)) { r[p.k].push(id); if (p.k === 'here' && awake(p)) r.up++; }
      r.clear = Math.min(r.clear, soonest(p, sit.to));
    });
    return r;
  }

  // Tags that come from Torn's own numbers.
  function judge(e, c) {
    const tags = [];
    if (!e || e.m30 == null) return { hit: false, tags: tags };
    const big = e.m30 >= c.big * 1e6, now = e.m30 >= SMALL, abroad = e.a30 >= c.ab, hated = e.en >= c.en;
    if (abroad) tags.push('Overseas');
    if (hated) tags.push('Many enemies');
    if (!now) tags.push('Quiet');
    if (e.cs && c.ff) tags.push('Mug protection');
    return { hit: big || (now && (abroad || hated)), big: big, tags: tags };
  }
  function tagsOf(id, c, stats) {
    const it = c.list[id] || {}, out = (it.t || []).slice();
    if (it.me) out.unshift('Mugged you ' + it.me[0] + 'x');
    judge(stats[id], c).tags.forEach(function (t) { if (out.indexOf(t) < 0) out.push(t); });
    return out;
  }

  /* ---------- jobs ---------- */
  const LEVELS = ['basic,travel,money,cooldowns,bloodtype,travelinventory,bars', 'basic,travel,money,cooldowns,bloodtype', 'basic,travel', 'basic'];
  async function checkMe() {
    const st = getState();
    const from = Date.now() - (st.lvAt || 0) > 6 * HOUR ? 0 : st.lv || 0;
    let d = null, lv = from;
    for (; lv < LEVELS.length && !d; lv++) {
      try { d = await paced('/user', Object.assign({ selections: LEVELS[lv] }, fresh())); } catch (e) { if (!e.own || lv === LEVELS.length - 1) throw e; }
    }
    lv--;
    const u = d.profile || d.basic || d, p = parseStatus(u.status), t = d.travel, b = d.bloodtype, ti = d.travelinventory;
    editState(function (s) {
      const was = s.me || {};
      s.lv = lv;
      if (!from) { s.lvAt = Date.now(); s.single = 0; }
      s.me = {
        id: u.id, n: u.name, k: p.k, c: p.c, u: (u.status.until || 0) * 1000, at: Date.now(),
        arr: t && t.arrival_at && p.k === 'out' ? t.arrival_at * 1000 : 0,
        wal: d.money ? d.money.wallet : null, cd: d.cooldowns ? d.cooldowns.medical : null,
        blood: b ? { t: b.type, ok: (b.compatible_bags || []).map(function (x) { return x.name; }) } : lv < 2 ? null : was.blood || null,
        en: d.bars ? d.bars.energy.current : null, life: d.bars ? [d.bars.life.current, d.bars.life.maximum] : null,
        cap: ti ? ti.capacity.base : null, pack: ti ? ti.inventory.filter(function (x) { return x.item; }).map(function (x) { return x.item.name; }) : null,
      };
      if ((was.k !== p.k || was.c !== p.c) && (p.k === 'home' || p.k === 'back')) { s.alerts = {}; s.banner = ''; s.rank = 0; s.ping = 0; s.mute = 0; }
    });
  }
  async function checkPlayer(id) {
    let u;
    try { u = (await paced('/user/' + id + '/profile', fresh())).profile; }
    catch (e) {
      if (!e.own) throw e;
      editState(function (s) { s.ppl[id] = Object.assign({ seen: [] }, s.ppl[id], { at: Date.now() }, e.code === 6 ? { k: 'bad', c: '' } : {}); });
      return;
    }
    editState(function (s) { record(s, id, u); });
    editStats(function (x) { if (x[id]) x[id].en = u.enemies; });
    const n = {}; n[id] = u.name; rename(n);
  }
  // One call covers every listed mugger in the same faction.
  async function checkFaction(f) {
    const list = getCfg().list, found = {};
    let all = [];
    try { all = members(await paced('/faction/' + f + '/members', fresh())); } catch (e) { if (!e.own) throw e; }
    editState(function (s) {
      all.forEach(function (m) { if (list[m.id]) { found[m.id] = m.name; record(s, String(m.id), m, f); } });
      Object.keys(s.ppl).forEach(function (id) { if (s.ppl[id].f === f && !found[id]) s.ppl[id].f = 0; }); // left the faction
    });
    rename(found);
  }
  const members = function (d) { return Array.isArray(d.members) ? d.members : Object.keys(d.members || {}).map(function (k) { return d.members[k]; }); };

  function flat(x) {
    const o = {};
    if (Array.isArray(x)) x.forEach(function (v) { o[v.name] = v.value; });
    else if (x) Object.keys(x).forEach(function (k) { if (typeof x[k] === 'number') o[k] = x[k]; });
    return o;
  }
  // How long a look-up stays good: two weeks for someone who has hardly ever mugged, two days for the rest.
  const knows = function (e) { return !!e && Date.now() - e.at < (e.mt < SMALL ? 14 : 2) * DAY; };
  // Secret Pockets: staff of a clothing store (type 5) with 7 stars or more lose 75% less to a mug.
  const pockets = function (j) { return j && j.type_id === 5 && j.rating >= 7 ? 1 : 0; };
  async function checkJob(id) {
    let j = null;
    try { j = (await paced('/user/' + id + '/job')).job; } catch (e) { if (!e.own) throw e; }
    editStats(function (x) { if (x[id]) x[id].cs = pockets(j); });
  }
  const MIX = ['profile,personalstats,job', 'profile,personalstats'];
  // Enemies, mug totals and trips, now and 30 days ago. Two calls a player, or one if they have hardly ever mugged.
  async function lookup(id, both) {
    const none = function (o) { return !Object.keys(o).length; }, missing = function () { return apiError(25, 'Torn sent no stats'); };
    let u = null, a = {}, b = null, j;
    for (let i = getState().single || 0; i < MIX.length && none(a); i++) {
      try {
        const d = await paced('/user', { selections: MIX[i], id: id, stat: ASK });
        u = d.profile; a = flat(d.personalstats); j = d.job;
      } catch (e) { if (!e.own || e.code === 6) throw e; }
      if (none(a)) editState(function (s) { s.single = i + 1; });
    }
    if (!u) u = (await paced('/user/' + id + '/profile')).profile;
    if (none(a)) a = flat((await paced('/user/' + id + '/personalstats', { stat: ASK })).personalstats);
    if (none(a)) throw missing();
    const total = a.moneymugged || 0;
    if (both || total >= SMALL) {
      b = flat((await paced('/user/' + id + '/personalstats', { stat: ASK, timestamp: sec() - 30 * 86400 })).personalstats);
      if (none(b) && u.age > 35) throw missing();
    }
    const gain = function (k) { return Math.max(0, (a[k] || 0) - ((b && b[k]) || 0)); }, trips = {};
    if (b) Object.keys(TRIPS).forEach(function (k) { const n = gain(k); if (n) trips[TRIPS[k]] = n; });
    const e = { n: u.name, lv: u.level, en: u.enemies || 0, mt: total, aa: a.attackswonabroad || 0, m30: b ? gain('moneymugged') : total, a30: b ? gain('attackswonabroad') : 0, t: trips, at: Date.now() };
    editStats(function (x) {
      e.cs = j === undefined ? (x[id] || {}).cs : pockets(j);
      x[id] = e;
      const list = getCfg().list; // strangers from long ago make room
      Object.keys(x).forEach(function (k) { if (!list[k] && e.at - x[k].at > 14 * DAY) delete x[k]; });
    });
    if (getCfg().list[id]) { editState(function (s) { record(s, id, u); }); const n = {}; n[id] = u.name; rename(n); }
    return { e: e, u: u };
  }
  async function runQueue() {
    const job = getQueue().items[0], id = job[0], src = job[1], known = getStats()[id];
    let u = null, bad = 0;
    if (!knows(known)) {
      try { u = (await lookup(id, src === 'mine' || src === 'ids')).u; } catch (e) { if (!e.own) throw e; if (e.code !== 6) bad = e.code; }
    }
    const c = getCfg(), e = getStats()[id], good = !c.skip[id] && judge(e, c).hit, listed = !!c.list[id];
    if (good && !listed) {
      add([[id, e.n]], src);
      if (u) editState(function (s) { record(s, id, u); });
    }
    editQueue(function (q) {
      q.items = q.items.filter(function (x) { return x[0] !== id; });
      q.done++;
      q.bad = bad ? (q.bad || 0) + 1 : 0;
      q.code = bad;
      if (q.bad >= 3) { q.items = []; q.total = q.done; } // Torn keeps refusing: stop and say so
      if (good && !listed) q.added++; else if (!listed && !bad) q.skipped++;
    });
  }
  async function loadItems() {
    const d = await paced('/torn/items', { cat: 'All' }), out = [];
    (d.items || []).forEach(function (i) {
      const v = i.value || {}, shops = v.shops || (v.vendor ? [{ country: v.vendor.country, buy_price: v.buy_price }] : []);
      shops.forEach(function (x) { if (ROUTES[x.country] && x.buy_price) out.push([i.id, i.name, x.country, x.buy_price]); });
    });
    out.sort(function (a, b) { return a[1] < b[1] ? -1 : 1; });
    save(ITEMS, { at: Date.now(), list: out });
  }
  async function loadOwn() {
    let items = [];
    try { items = (await paced('/user/inventory', { cat: 'Medical', limit: 250 })).inventory.items; } catch (e) { if (!e.own) throw e; }
    editState(function (s) { s.own = { at: Date.now(), i: {} }; items.forEach(function (x) { if (medical(x.name, s.me)) s.own.i[x.name] = (s.own.i[x.name] || 0) + x.amount; }); });
  }

  /* ---------- what to check next ---------- */
  const active = function () { return !!dash || onTravel(); };
  function gapFor(sit, p, e, c) {
    if (sit.phase === 'back' && !dash) return Infinity;
    if ((sit.phase === 'home' || sit.phase === 'back') && !active()) return Infinity;
    const abroad = sit.phase === 'abroad', left = sit.me.arr ? sit.me.arr - Date.now() : 0;
    if (threat(p, sit.to)) {
      if (!abroad) return sit.phase === 'out' && left < 10 * MIN ? 20000 : 90000;
      if (sit.me.k === 'hosp' && sit.me.u - Date.now() > 5 * MIN) return 90000; // nobody can attack you there
      if (p.k === 'here' && awake(p)) return 15000;
      return p.k === 'out' && win(p).from - Date.now() > 10 * MIN ? 2 * MIN : 40000;
    }
    let g = abroad ? 6 * MIN : sit.phase === 'out' ? 10 * MIN : 5 * MIN;
    if (e && e.m30 < SMALL) g *= 2;
    if (e && (e.a30 >= c.ab || (e.t && e.t[sit.to] >= 3))) g /= 2; // the ones who hunt abroad come first
    // Look again well before they could have flown there.
    return p ? Math.min(g, Math.max(MIN, soonest(p, sit.to) - p.at - 15 * MIN)) : g;
  }
  function meGap(sit) {
    if (sit.phase === 'abroad') return 20000;
    if (sit.phase === 'out') return sit.me.arr && sit.me.arr > Date.now() + 90000 ? 2 * MIN : 10000;
    return active() ? MIN : 5 * MIN;
  }
  // A flight or a hospital stay starts with a tap. Look at your own status right after it, so the phone alert is set
  // before you lock the phone. Without this it could take a minute.
  let soon = [];
  document.addEventListener('click', function () {
    const c = getCfg(), there = situation(c, getState()).phase === 'abroad', now = Date.now();
    if (app() && c.lock && (there || onTravel())) soon = there ? [now + 2500] : [now + 2500, now + 9000];
  }, true);
  let turn = 0;
  function nextJob() {
    const c = getCfg(), s = getState(), st = getStats(), sit = situation(c, s), now = Date.now(), q = getQueue();
    if (soon.length && now >= soon[0]) { soon.shift(); if (s.me && now - s.me.at > 2000) return checkMe; }
    if (!s.me || now - s.me.at >= meGap(sit)) return checkMe;
    // Looking up new players shares the time with checks, except when you are abroad or about to land.
    const urgent = sit.phase === 'abroad' || (sit.phase === 'out' && sit.me.arr && sit.me.arr - now < 10 * MIN);
    const asked = q.items[0] && (q.items[0][1] === 'page' || q.items[0][1] === 'ids'), waiting = {}, teams = {};
    const f = c.ff ? getScores() : null, hunt = f && dash && tab === 'mug', land = spot(sit);
    if (!urgent) q.items.forEach(function (x) { waiting[x[0]] = 1; });
    Object.keys(c.list).forEach(function (id) {
      const p = s.ppl[id];
      if (p ? p.k === 'bad' : waiting[id]) return;
      let gap = gapFor(sit, p, st[id], c);
      // With the Targets tab open, the ones you can beat come first.
      if (hunt && gap > 2 * MIN && (!p || beside(p, land) || coming(p, land)) && beats(id, c, f)) gap = 2 * MIN;
      if (gap === Infinity) return;
      const v = (now - (p ? p.at : 0)) / gap, key = p && p.f ? 'f' + p.f : 'p' + id;
      const t = teams[key] || (teams[key] = { v: 0, n: 0, id: id, f: p ? p.f : 0 });
      t.n++;
      if (v > t.v) { t.v = v; t.id = id; }
    });
    let best = null;
    Object.keys(teams).forEach(function (k) { const t = teams[k]; if (t.v >= 1 && (!best || t.v > best.v)) best = t; });
    if (q.items.length && (!best || ((asked || !urgent) && ++turn % 3))) return runQueue;
    if (best) return best.n > 1 ? function () { return checkFaction(best.f); } : function () { return checkPlayer(best.id); };
    if (f && active()) {
      const j = Object.keys(c.list).filter(function (id) { return st[id] && st[id].cs === undefined && beats(id, c, f) && (!urgent || beside(s.ppl[id], land)); })[0];
      if (j) return function () { return checkJob(j); };
    }
    if (!active() || urgent) return null;
    if (now - (load(ITEMS).at || 0) > DAY) return loadItems;
    if (sit.phase === 'home' && s.lv < 2 && s.me.blood && (!s.own || now - s.own.at > 15 * MIN)) return loadOwn;
    const old = Object.keys(c.list).filter(function (id) { return !(s.ppl[id] && s.ppl[id].k === 'bad') && (!st[id] || now - st[id].at > 4 * DAY); })[0];
    return old ? function () { return lookup(old, true).catch(function (e) { if (!e.own) throw e; editStats(function (x) { x[old] = Object.assign({}, x[old], { at: Date.now() }); }); }); } : null;
  }

  // Only one tab checks. A visible tab takes over from a hidden one.
  const TAB = (function () { // same id after a page change, so checking carries on straight away
    const n = Math.random().toString(36).slice(2);
    try { const o = sessionStorage.getItem('mugw2_tab') || n; sessionStorage.setItem('mugw2_tab', o); return o; } catch (e) { return n; }
  })();
  function lead() {
    const l = load(LOCK), now = Date.now();
    if (l.id && l.id !== TAB && now - l.ts < 8000 && !(l.hid && !document.hidden)) return false;
    save(LOCK, { id: TAB, ts: now, hid: document.hidden });
    return true;
  }
  async function loop() {
    for (;;) {
      try {
        if (getCfg().on && myKey() && lead()) {
          if (scoresDue()) scores(); // FFScouter has its own limit, so this runs beside the Torn checks
          const job = nextJob();
          if (job) { await job(); alerts(); ahead(); continue; }
          ahead();
        }
      } catch (e) {
        if (!e || e.code === undefined) { boom('checking', e); await sleep(20000); } else if (e.own) await sleep(5000);
      }
      await sleep(900);
    }
  }

  /* ---------- alerts ---------- */
  let audio = null;
  document.addEventListener('pointerdown', function () { // browsers only allow sound after a tap
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch (e) { /* no audio */ }
  }, { passive: true });
  function beep() {
    try {
      [0, 0.22, 0.44].forEach(function (t) {
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(audio.destination);
        o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.14);
      });
    } catch (e) { /* not unlocked yet */ }
    try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) { /* unsupported */ }
  }
  // Alerts stay rare. In the air: once, just before you land. Abroad: when someone new is active and you carry cash,
  // at most every 10 minutes. In hospital: only when your time there is about to end. Nobody is announced twice in a trip.
  const activeThere = function (c, s, sit, f) { return Object.keys(c.list).filter(function (id) { const p = s.ppl[id]; return threat(p, sit.to) && p.k === 'here' && awake(p) && !(c.soft && beats(id, c, f)); }); };
  function alerts() {
    const c = getCfg(), s = getState(), sit = situation(c, s), me = sit.me, now = Date.now();
    if (sit.phase !== 'out' && sit.phase !== 'abroad') return;
    const f = c.ff ? getScores() : null, left = me.u - now, to = the(sit.to);
    const waking = me.k === 'hosp' && left > 0 && left < 5 * MIN && s.alerts.wake !== me.u;
    const there = activeThere(c, s, sit, f);
    const news = there.filter(function (id) { return !s.alerts[id]; }), n = news.length;
    const landing = sit.phase === 'out' && !s.alerts.land && (!me.arr || me.arr - now < 6 * MIN);
    const exposed = me.k === 'here' && (me.wal == null || me.wal > RICH) && !(now >= s.ping && now - s.ping < 10 * MIN);
    const muggers = c.al && !s.mute && n > 0 && (landing || exposed);
    if (!waking && !muggers) return;
    // Just opened Torn, with old results: give the checks a moment, so one alert covers everyone instead of the first one found.
    if (muggers && Object.keys(c.list).some(function (id) { const p = s.ppl[id]; return !p || (p.k !== 'bad' && now - p.at > 25 * MIN); })) {
      const since = s.found > 0 && s.found <= now && now - s.found < 5 * MIN ? s.found : 0;
      if (!since) editState(function (x) { x.found = now; });
      if (!since || now - since < (landing ? MIN : 25000)) return;
    }
    let text = '';
    if (muggers) {
      const who = n === 1 ? (c.list[news[0]].n || 'Player ' + news[0]) + ' is' : n + (there.length > n ? ' more' : '') + ' muggers are';
      const o = n === 1 ? odds(news[0], c, f) : null, can = news.filter(function (id) { return beats(id, c, f); }).length;
      text = (landing && me.arr ? 'You land in ' + to + ' at ' + tct(me.arr) + ' TCT. ' + who + ' active there.' : who + ' active in ' + to + '.') +
        (o && o[2] ? { ok: ' You can beat them', warn: ' Risky for you', bad: ' Too strong for you' }[o[0]] + ' (FF ' + o[2].toFixed(2) + ').' : n > 1 && can ? ' You can beat ' + (can === n ? 'all of them.' : can + '.') : '');
    } else text = 'Your hospital time ends at ' + tct(me.u) + ' TCT.' + (there.length ? ' ' + some(there.length, 'mugger is', 'muggers are') + ' active here.' : '') + ' Fly home or self-hosp again.';
    editState(function (x) {
      x.found = 0;
      if (muggers) { news.forEach(function (id) { x.alerts[id] = 1; }); x.ping = now; if (landing) x.alerts.land = 1; }
      else { there.forEach(function (id) { x.alerts[id] = 1; }); x.alerts.wake = me.u; x.ping = now; } // they were counted in this one
      // an unread hospital warning is not replaced by a mugger
      if (!(x.banner && x.rank > (muggers ? 2 : 3))) { x.banner = text; x.rank = muggers ? 2 : 3; }
    });
    if (c.sound) beep();
    const pda = app(), held = (s.phone || {}).hosp;
    if (pda && !muggers && held && held.ok && held.end === me.u) { /* the phone already has this one, see below */ } else if (pda) {
      try { Promise.resolve(pda.callHandler('scheduleNotification', { title: 'Mugger Watch', subtitle: text, id: 7341, timestamp: Date.now() + 3000, overwriteID: true, launchNativeToast: false, tag: 'mugger-watch' })).catch(function () {}); } catch (e) { /* the banner still shows */ }
    } else if (document.hidden && window.Notification && Notification.permission === 'granted') {
      try { new Notification('Mugger Watch', { body: text, tag: 'mugger-watch' }); } catch (e) { /* the banner still shows */ }
    }
  }

  /* ---------- alerts on a locked phone ---------- */
  // Nothing in here runs while Torn is closed or the phone is locked. So as soon as you take off, or go into hospital
  // abroad, Torn PDA hands the phone an alert for 5 minutes before the end. The phone shows it by itself. It can only say
  // what was known when it was set, so it asks you to open Torn and look again.
  const LEAD = 5 * MIN, SLOT = { land: 7342, hosp: 7343 };
  const app = function () { const p = window.flutter_inappwebview; return p && p.callHandler ? p : null; };
  const hand = function (name, args) { return within(Promise.resolve(app().callHandler(name, args)), 8000); };
  function ending(k, c, s, sit) { // when the thing to warn about happens, or 0
    if (!c.lock || !s.me || !(c.on || s.err)) return 0;
    if (k === 'hosp') return sit.phase === 'abroad' && sit.me.k === 'hosp' ? sit.me.u : 0;
    return c.al && !s.mute && !s.alerts.land && sit.phase === 'out' ? sit.me.arr : 0;
  }
  let handing = false;
  async function ahead() {
    if (!app() || handing) return;
    handing = true;
    try {
      for (const k of Object.keys(SLOT)) {
        const c = getCfg(), s = getState(), sit = situation(c, s), now = Date.now(), h = (s.phone || {})[k], end = ending(k, c, s, sit), when = end - LEAD, fresh = !h || h.end !== end;
        const keepIt = function (v) { editState(function (x) { x.phone = x.phone || {}; if (v) x.phone[k] = v; else delete x.phone[k]; }); };
        if (h && fresh) { // you got out, landed, muted it or your time changed
          if (h.ok && h.end - LEAD > now) await hand('cancelNotification', { id: SLOT[k] }).catch(function () {});
          keepIt(null);
        }
        if (!end || when < now + 5000) continue; // the alert inside Torn covers the last minutes
        const who = activeThere(c, s, sit, c.ff ? getScores() : null), n = who.length, to = the(sit.to);
        const text = (k === 'land' ? 'You land in ' + to + ' at ' + tct(end) + ' TCT. Open Torn and check for muggers first.' : 'Your hospital time in ' + to + ' ends at ' + tct(end) + ' TCT. Open Torn, then fly home or self-hosp again.') +
          (n ? ' ' + some(n, 'mugger was', 'muggers were') + ' active there at ' + tct(Math.max.apply(null, who.map(function (id) { return s.ppl[id].at; }))) + '.' : '');
        if (!fresh && (h.ok ? h.text === text || now - h.set < (h.n === n ? 5 * MIN : 10000) : now - h.set < MIN)) continue;
        let bad = '';
        try {
          const r = await hand('scheduleNotification', { title: 'Mugger Watch', subtitle: text, id: SLOT[k], timestamp: when, overwriteID: true, urlCallback: 'https://www.torn.com/page.php?sid=travel', tag: 'mugger-watch',
            launchNativeToast: fresh || !h.ok, toastMessage: 'Phone alert set for ' + tct(when) + ' TCT', toastColor: 'green', toastDurationSeconds: 4 });
          if (r && r.status === 'error') bad = String(r.message || 'refused');
        } catch (e) { bad = String((e && e.message) || e); }
        keepIt({ end: end, set: now, n: n, text: text, ok: !bad, bad: bad });
      }
    } catch (e) { boom('phone alert', e); }
    handing = false;
  }
  function phoneNote(x) {
    const k = x.sit.phase === 'out' ? 'land' : 'hosp', h = (x.s.phone || {})[k];
    if (!app() || !h || h.end !== ending(k, x.c, x.s, x.sit) || h.end - LEAD < Date.now()) return '';
    return '<p class="note">' + (h.ok ? 'Phone alert set for ' + tct(h.end - LEAD) + ' TCT. It comes even if Torn is closed or your phone is locked.' : 'Torn PDA didn\u2019t accept the phone alert, so keep Torn open until you ' + (k === 'land' ? 'land.' : 'leave hospital.')) + '</p>';
  }

  /* ---------- trip check ---------- */
  // -> 'in' (puts you in hospital), minutes it takes off, or null
  function medical(name, me) {
    const n = String(name).toLowerCase().replace(/\s+/g, ' ');
    if (/^ipecac/.test(n)) return 'in';
    if (/^morphine/.test(n)) return 70;
    if (/^first aid kit/.test(n)) return 40;
    if (/^small first aid kit/.test(n)) return 20;
    const bag = n.match(/^blood bag ?:? ?((?:ab|a|b|o)[+-])$/);
    if (!bag || !me || !me.blood) return null;
    return me.blood.ok.some(function (x) { return x.toLowerCase().replace(/\s+/g, ' ') === n; }) ? 120 : 'in';
  }
  const bagType = function (n) { return String(n).replace(/^.*:\s*/, ''); };
  const nice = function (n) { return /^blood bag/i.test(n) ? bagType(n) + '\u00a0blood\u00a0bag' : n; };
  function plan(c, s, sit) {
    const me = sit.me, shop = (load(ITEMS).list || []).filter(function (i) { return i[2] === sit.to; }), b = c.buy[sit.to] || {};
    const it = shop.filter(function (i) { return b.id ? i[0] === b.id : i[1] === 'Xanax'; })[0] || null;
    const price = b.price || (it ? it[3] : 0), qty = b.qty || me.cap || 30, cost = price * qty;
    return { shop: shop, it: it, price: price, own: !!b.price, qty: qty, cost: cost, need: Math.round(cost * (1 + c.spare / 100)), what: it ? it[1] : 'items' };
  }
  function cashCheck(c, s, sit, t) {
    const me = sit.me, w = me.wal, mug = function (n) { return money(n * 0.05) + ' to ' + money(n * 0.2); };
    if (s.lv > 1) return ['q', 'Cash not checked', 'Your API key needs Limited access for this.'];
    if (w == null) return ['q', 'Checking your cash', ''];
    if (sit.phase === 'abroad' && me.k === 'hosp') return ['ok', 'You carry ' + money(w), 'Nobody can mug you while you\u2019re in hospital.'];
    if (sit.phase === 'abroad') return w > RICH ? ['warn', 'You carry ' + money(w), 'A mug would take ' + mug(w) + '. Spend it and leave.'] : ['ok', 'Only ' + money(w) + ' on you', 'Not much for a mugger to take.'];
    if (!t.cost) return ['q', 'You carry ' + money(w), load(ITEMS).at ? 'Choose what you buy to see how much is enough.' : 'Loading prices abroad.'];
    const load1 = num(t.qty) + ' ' + t.what, costs = load1 + (t.qty === 1 ? ' costs ' : ' cost ') + money(t.cost);
    const extra = w - t.need;
    if (sit.phase === 'out') {
      return extra > 1e6 ? ['warn', 'You carry ' + money(extra) + ' too much', 'It\u2019s too late to bank it. A mug would take ' + mug(w) + ' of your ' + money(w) + '.'] : ['ok', 'Cash is right', 'You carry ' + money(w) + '. If you get mugged you lose ' + mug(w) + '.'];
    }
    if (w < t.cost) return ['warn', money(t.cost - w) + ' short', 'You carry ' + money(w) + ', and ' + costs + '.'];
    if (extra > 1e6) return ['bad', 'Leave ' + money(extra) + ' behind', 'You carry ' + money(w) + '. ' + costs + ', so ' + money(t.need) + ' is enough with ' + c.spare + '% spare.'];
    return ['ok', 'Cash is right', 'You carry ' + money(w) + ', and ' + costs + '.'];
  }
  function bagCheck(c, s, sit) {
    const me = sit.me, pack = me.pack, r = { hide: '', out: '', row: null };
    const say = function () { r.row = Array.prototype.slice.call(arguments); return r; };
    let mins = 0;
    (pack || []).forEach(function (n) { const m = medical(n, me); if (m === 'in') r.hide = r.hide || n; else if (m) { mins += m; if (!r.out || m > medical(r.out, me)) r.out = n; } });
    if (mins < 90) r.out = '';
    if (me.k === 'hosp' && me.c) return say('ok', 'You\u2019re in hospital until ' + tct(me.u) + ' TCT', 'Nobody can attack you until then.' + (r.out ? ' Your ' + nice(r.out) + ' gets you out sooner.' : pack ? ' You have nothing packed to get out sooner.' : ''));
    if (s.lv > 0 && !pack) return say('q', 'Blood bags not checked', s.lv > 1 ? 'Your API key needs Limited access for this.' : 'Torn isn\u2019t sharing your Travel Inventory right now, so look there yourself.');
    if (!pack) return say('q', 'Checking your blood bags', '');
    if (r.hide && r.out) return say('ok', 'Self-hosp items packed', 'Your ' + nice(r.hide) + ' puts you in hospital, your ' + nice(r.out) + ' gets you out.');
    if (!me.blood) return say('q', 'Blood type unknown', 'Fill one Empty Blood Bag in Torn. Then I can tell the wrong bags from the right ones.');
    const right = me.blood.ok.map(bagType), wrong = BAGS.filter(function (b) { return right.indexOf(b) < 0; });
    const own = (s.own && s.own.i) || {}, mine = function (k) { return Object.keys(own).filter(function (n) { return (medical(n, me) === 'in') === k && (k || medical(n, me) === 120); }).map(function (n) { return bagType(n) + ' (' + own[n] + ')'; }); };
    const have = mine(true).concat(mine(false)).slice(0, 4), tail = have.length ? ' You own ' + have.join(', ') + '.' : '';
    const wrongText = wrong.length ? 'a wrong bag (' + wrong.filter(function (x) { return /\+/.test(x); }).concat(wrong).slice(0, 2).join(' or ') + ')' : 'Ipecac Syrup';
    const rightText = right.length === 8 ? 'any blood bag' : 'a right one (' + [me.blood.t].concat(right.filter(function (x) { return x !== me.blood.t; })).slice(0, 2).join(' or ') + ')';
    if (sit.phase !== 'home') return r.hide ? say('warn', 'You can self-hosp, but not get out early', 'Your ' + nice(r.hide) + ' means 60 to 90 minutes in hospital.') : say('bad', 'No blood bag packed', 'You can\u2019t self-hosp on this trip. Buy and leave at once, or fly home.');
    if (r.hide) return say('warn', 'Pack a bag to get out', 'Add ' + rightText + ' to your Travel Inventory. Your ' + nice(r.hide) + ' alone means 60 to 90 minutes in hospital.' + tail);
    return say('bad', 'Pack blood bags before you fly', 'Add ' + wrongText + ' to self-hosp and ' + rightText + ' to get out. They go in your Travel Inventory.' + tail);
  }
  function coolCheck(s, sit) {
    const cd = sit.me.cd;
    if (cd == null) return null;
    const h = Math.floor(cd / 3600), m = Math.floor(cd % 3600 / 60), text = h ? h + 'h ' + m + 'm' : m + 'm';
    return cd >= 5 * 3600 ? ['warn', 'Medical cooldown is ' + text, 'The limit is 6 hours without faction upgrades. You may only get one use, and you need two.'] : ['ok', 'Room for medical items', cd ? 'Your medical cooldown is ' + text + '.' : 'You have no medical cooldown.'];
  }
  function verdict(c, s, sit, d) {
    const me = sit.me, safe = sit.phase === 'abroad' && me.k === 'hosp', land = safe ? 'They can\u2019t attack you in hospital, and you\u2019re there until ' + tct(me.u) + ' TCT.' : sit.phase === 'out' && me.arr ? 'You land at ' + tct(me.arr) + ' TCT.' : '';
    if (!myKey()) return ['warn', 'Add your API key to start', 'Tap the gear.'];
    if (!c.on) return ['warn', 'Checking is paused', s.err || 'What you see may be old.'];
    if (!d.n) return ['warn', 'Your mugger list is empty', 'Open Find to fill it.'];
    if (sit.phase === 'back' && !dash) return ['ok', 'You\u2019re flying home', 'Checks start again before your next trip.'];
    const off = d.here.length - d.up, on = [off && d.up ? some(off, 'more is', 'more are') + ' there but offline.' : '', d.out.length ? some(d.out.length, 'more is', 'more are') + ' flying there.' : '', d.hosp.length ? some(d.hosp.length, 'more is', 'more are') + ' in hospital there.' : ''].join(' ').trim();
    if (off && !d.up) return ['warn', some(off, 'mugger') + ' in ' + the(sit.to) + ', offline', ['They could come back online at any time.', on, land].join(' ').trim()];
    if (d.up) return [safe ? 'warn' : 'bad', some(d.up, 'mugger') + ' in ' + the(sit.to) + ' now', [on, land].join(' ').trim() || (sit.phase === 'abroad' ? 'They can attack you right now.' : 'Some may leave before you land, so look again in the air.')];
    if (d.out.length) {
      const w = win(s.ppl[d.out[0]]), now = Date.now();
      return ['warn', some(d.out.length, 'mugger') + ' flying to ' + the(sit.to), [d.out.length === 1 && w ? (w.from > now ? 'Lands about ' + tct(w.from) + ' to ' + tct(w.to) + '.' : 'Could land any time.') : '', land].join(' ').trim() || 'See the list for landing times.'];
    }
    if (d.hosp.length) return ['warn', some(d.hosp.length, 'mugger') + ' in hospital in ' + the(sit.to), ('They can use a medical item and get out. ' + land).trim()];
    if (d.wait) return ['q', 'Still checking your list', num(d.n - d.wait) + ' of ' + num(d.n) + ' done. ' + land];
    if (d.clear === Infinity) return ['q', 'No valid players on your list', 'Torn doesn\u2019t know these IDs.'];
    if (d.clear <= Date.now() + MIN) return ['q', 'Updating your list', 'The last results are too old to trust.'];
    return ['ok', 'No one on your list before ' + tct(d.clear) + ' TCT', ((d.n === 1 ? 'The one mugger on your list can\u2019t' : 'None of your ' + num(d.n) + ' muggers can') + ' reach ' + the(sit.to) + ' before then. Strangers still can. ' + land).trim()];
  }

  /* ---------- adding and importing ---------- */
  function add(pairs, src) {
    let n = 0;
    const me = (getState().me || {}).id;
    editCfg(function (c) {
      pairs.forEach(function (p) {
        const id = String(p[0]);
        if (Number(id) === me) return;
        if (src === 'ids' || src === 'mine') delete c.skip[id];
        if (c.list[id] || c.skip[id]) return;
        c.list[id] = { n: p[1] || '', t: [], s: src, d: Date.now() };
        n++;
      });
    });
    return n;
  }
  function drop(id) {
    editCfg(function (c) { delete c.list[id]; c.skip[id] = 1; });
    editState(function (s) { delete s.ppl[id]; });
  }
  function enqueue(ids, src) {
    const me = String((getState().me || {}).id || ''), c = getCfg();
    editQueue(function (q) {
      if (!q.items.length) { q.total = 0; q.done = 0; q.added = 0; q.skipped = 0; q.bad = 0; }
      const have = {};
      q.items.forEach(function (x) { have[x[0]] = 1; });
      ids.forEach(function (id) {
        id = String(id);
        if (have[id] || id === me || (c.skip[id] && src !== 'ids')) return;
        have[id] = 1; q.items.push([id, src]); q.total++;
      });
      if (src === 'ids' || src === 'page') q.items.sort(function (a, b) { return (b[1] === src) - (a[1] === src); }); // what you just asked for goes first
    });
  }
  let msg = '';
  function tell(t) { msg = t; draw(true); }
  function failed(e) {
    if (!e || e.code === undefined) { boom('import', e); return; }
    tell(e.code === 16 ? 'Your API key needs Limited access for this.' : 'That didn\u2019t work: ' + e.message);
  }
  async function importMine() {
    try {
      tell('Reading your attack log\u2026');
      if (!getState().me) await checkMe();
      const me = getState().me.id, found = {}, seen = {};
      let to = 0, hidden = 0, count = 0, oldest = sec();
      for (let i = 0; i < 12; i++) {
        const d = await paced('/user/attacksfull', Object.assign({ filters: 'incoming', limit: 1000, sort: 'DESC' }, to ? { to: to } : {}));
        const rows = (d.attacks || []).filter(function (x) { return !seen[x.id]; });
        if (!rows.length) break;
        rows.forEach(function (x) {
          seen[x.id] = 1; count++; oldest = Math.min(oldest, x.ended);
          if (x.result !== 'Mugged' || !x.defender || x.defender.id !== me) return;
          if (!x.attacker) { hidden++; return; }
          const o = found[x.attacker.id] = found[x.attacker.id] || [0, 0];
          o[0]++; o[1] = Math.max(o[1], x.ended * 1000);
        });
        to = oldest;
        tell('Reading your attack log\u2026 ' + num(count) + ' attacks');
      }
      const ids = Object.keys(found), n = add(ids.map(function (id) { return [id, '']; }), 'mine');
      editCfg(function (c) { ids.forEach(function (id) { if (c.list[id]) c.list[id].me = found[id]; }); });
      enqueue(ids, 'mine');
      tell(ids.length ? 'Found ' + some(ids.length, 'mugger') + ' in ' + num(count) + ' attacks since ' + day(oldest * 1000) + ' ' + new Date(oldest * 1000).getUTCFullYear() + '. ' + num(n) + ' new.' + (hidden ? ' ' + some(hidden, 'mug') + ' had no name because the attacker used stealth.' : '') : 'No named muggers in ' + num(count) + ' attacks.');
    } catch (e) { failed(e); }
  }
  async function importEnemies() {
    try {
      tell('Reading your enemies list\u2026');
      const ids = [];
      for (let i = 0; i < 40; i++) {
        const l = (await paced('/user/playerlists', { cat: 'enemies', limit: 50, offset: i * 50 })).playerlists || [];
        l.forEach(function (x) { ids.push(x.id); });
        if (l.length < 50) break;
      }
      enqueue(ids, 'enemy');
      tell(ids.length ? 'Checking ' + some(ids.length, 'player') + ' from your enemies list.' : 'Your Torn enemies list is empty.');
    } catch (e) { failed(e); }
  }
  async function importFaction(text) {
    const f = Number((text.match(/ID=(\d+)/i) || text.match(/\d+/) || [])[1] || (text.match(/\d+/) || [])[0]);
    if (!f) { tell('Type a faction ID or paste its link.'); return; }
    try {
      const l = members(await paced('/faction/' + f + '/members'));
      enqueue(l.map(function (m) { return m.id; }), 'fac');
      tell('Checking ' + some(l.length, 'member') + '. The ones who mug get added.');
    } catch (e) { if (e.own && e.code !== 16) tell('Torn has no faction with that ID.'); else failed(e); }
  }

  /* ---------- look ---------- */
  // One thin line on the page. A tap opens a small panel under it, another tap minimizes it again.
  const CSS = `
:host{all:initial;display:block;margin:0 0 6px}
*{box-sizing:border-box;min-width:0}
.mw{--pan:#1a2133;--deep:#121828;--line:#2b3550;--line2:#3b4970;--ink:#e8edf8;--ink2:#a8b4ce;--ink3:#8794b3;--blue:#4b97ee;--good:#57cf92;--care:#efbf52;--bad:#ff8585;
  color:var(--ink);font:12.5px/1.4 Inter,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;text-align:left;-webkit-text-size-adjust:100%}
h2,p,ol{margin:0;padding:0}
b{font-weight:600}
a{color:#9cc8ff}
button,input,select,textarea{font:inherit;color:inherit;margin:0}
button{cursor:pointer}
svg{fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;flex:none}
:focus-visible{outline:2px solid #9cc8ff;outline-offset:-2px}
[data-r]:empty{display:none}
.box{background:var(--pan);border:1px solid var(--line);border-radius:6px;overflow:hidden}
.bar{display:flex;align-items:center;height:30px;padding-right:0}
.bar.hot{background:#3d1a22}
.fold{flex:1 1 auto;align-self:stretch;display:flex;align-items:center;gap:7px;font-size:12px;border:0;background:none;padding:0 0 0 8px;overflow:hidden;white-space:nowrap;text-align:left}
.fold>svg{width:15px;height:15px;color:var(--ink3);margin-right:-2px}
.fold>svg.ok{color:var(--good)}.fold>svg.warn{color:var(--care)}.fold>svg.bad{color:var(--bad)}
.bit{display:flex;align-items:center;gap:4px;overflow:hidden;flex:0 1 auto;color:var(--ink2)}.bit:last-of-type{flex-shrink:50}
.bit span{overflow:hidden;text-overflow:ellipsis}
.bit.main{color:var(--ink);font-weight:600;flex-shrink:.2}
.tog{flex:none;align-self:stretch;width:28px;display:grid;place-items:center;border:0;background:none;padding:0;color:var(--ink3)}
.tog svg{width:16px;height:16px}
[aria-expanded=true]>.chev{transform:rotate(180deg)}
.dot{width:6px;height:6px;border-radius:50%;background:var(--ink3);flex:none;display:inline-block}
.dot.ok{background:var(--good)}.dot.warn{background:var(--care)}.dot.bad{background:var(--bad)}
.in{max-height:min(58vh,460px);overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;border-top:1px solid var(--line)}
.tabs{position:sticky;top:0;z-index:2;display:flex;gap:1px;background:var(--pan);border-bottom:1px solid var(--line);padding:3px}
.tabs button{flex:1 1 auto;display:grid;place-items:center;height:26px;border:0;border-radius:4px;background:none;color:var(--ink2);padding:0 5px;white-space:nowrap}
.tabs button[aria-selected=true]{background:#2d3b63;color:#fff;font-weight:600}
.tabs svg{width:15px;height:15px}
main{display:block;padding:0 9px}
section{padding:8px 0;border-bottom:1px solid var(--line);display:grid;gap:6px}
h2{font-size:12.5px;font-weight:650;line-height:1.3}
.note{color:var(--ink2);font-size:11.5px}
.msg{background:#243056;border-radius:5px;padding:6px 8px;margin-top:8px}
.msg.bad{background:#4a1f28}
.chk{display:grid;grid-template-columns:6px minmax(0,1fr);gap:0 8px}
.chk .dot{margin-top:6px}
.chk span{color:var(--ink2)}
.btn{height:26px;padding:0 9px;border:1px solid var(--line2);border-radius:5px;background:#25304d;font-size:12px;font-weight:500;color:var(--ink);white-space:nowrap}
.btn.main{background:#5a48d6;border-color:#5a48d6;color:#fff;font-weight:600}
.btn[aria-pressed=true]{background:#3a4c86;border-color:#8496da;color:#fff}
.btn:disabled{opacity:.5;cursor:default}
.bar .btn{height:22px;flex:none;margin-left:5px}
a.btn{display:inline-flex;align-items:center;text-decoration:none}
.acts{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.row{display:flex;gap:8px;align-items:center;justify-content:space-between}
.row>:first-child{flex:1 1 auto}
.row .btn{flex:none}
input,select,textarea{width:100%;height:30px;border:1px solid var(--line2);border-radius:5px;background:var(--deep);color:var(--ink);font-size:16px;padding:0 7px}
textarea{padding:5px 7px;height:52px;resize:vertical}
input::placeholder,textarea::placeholder{color:var(--ink3);font-size:12.5px}
input[type=checkbox]{width:16px;height:16px;accent-color:#8f7bf2;flex:none;padding:0}
label{display:grid;gap:2px;font-size:11.5px;color:var(--ink2)}
label.tick{display:flex;gap:7px;align-items:center;font-size:12.5px;color:var(--ink);min-height:22px}
label.side{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;align-items:center;font-size:12.5px;color:var(--ink)}
label.rule{grid-template-columns:minmax(0,1fr) 74px 52px;gap:7px;align-items:center;font-size:12.5px;color:var(--ink)}
label.rule span:last-child{color:var(--ink2);font-size:11.5px}
.form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 8px}
.pair{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px;align-items:center}
.pair .btn{height:30px}
.sh{display:flex;align-items:center;justify-content:space-between;width:100%;border:0;background:none;padding:0;text-align:left;font-weight:600;min-height:20px}
.sh .chev{width:16px;height:16px;color:var(--ink3)}
.sb{display:grid;gap:6px}
.people{display:grid}
.p{border-top:1px solid var(--line)}
.p:first-child{border-top:0}
.r{display:grid;width:100%;height:29px;grid-template-columns:6px minmax(0,1fr) auto minmax(40px,auto);gap:0 8px;align-items:center;border:0;background:none;padding:0;text-align:left;white-space:nowrap}
.nm{display:flex;align-items:center;gap:6px;overflow:hidden}
.nm b{overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
.s{color:var(--ink2);font-size:11.5px}
.n{text-align:right;font-variant-numeric:tabular-nums}
em{font-style:normal;font-size:11px;flex:none}
.ff{color:var(--ink3)}.ff.can{color:var(--good)}.ff.risk{color:var(--care)}.ff.hard{color:var(--bad)}
.you{color:#ffc7c7;background:#5b1f2b;border-radius:3px;padding:0 4px;line-height:15px}
.p.go{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 7px;align-items:center}
.p.go .btn{height:23px}
.more{grid-column:1/-1;padding:0 0 9px 14px;display:grid;gap:5px}
.more p{color:var(--ink2);font-size:11.5px}.more p b{color:var(--ink)}
.more .btn{height:24px}.more input{height:28px}
.nums{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;text-align:center;font-size:11px;color:var(--ink2)}
.nums b{display:block;font-size:14px;color:var(--ink)}
.chips{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none}
.chips .btn{flex:none;height:23px;padding:0 7px;font-size:11.5px}
table{width:100%;border-collapse:collapse;font-size:12px}
th{font-weight:500;color:var(--ink3);text-align:right;padding:0 0 3px 8px;font-size:11px}
td{border-top:1px solid var(--line);padding:0 0 0 8px;height:25px;text-align:right;font-variant-numeric:tabular-nums}
th:first-child,td:first-child{text-align:left;padding-left:0}
td .lk{border:0;background:none;padding:0;height:25px;text-align:left}
tr.on .lk{font-weight:650;color:#c3b8ff}
td.bad{color:var(--bad);font-weight:650}td.warn{color:var(--care);font-weight:650}
.tos td{text-align:left;height:auto;padding:4px 8px 4px 0;color:var(--ink2);vertical-align:top;font-size:11.5px}
.meter{display:block;height:4px;border-radius:2px;background:#26314f;overflow:hidden}
.meter i{display:block;height:100%;background:var(--blue)}
ol{list-style:none;display:grid;gap:5px;counter-reset:n}
ol li{counter-increment:n;display:grid;grid-template-columns:14px minmax(0,1fr);gap:5px;color:var(--ink2)}
ol li::before{content:counter(n) '.';color:var(--ink3)}
ol b{color:var(--ink)}
.foot{padding:6px 9px 7px;color:var(--ink3);font-size:11px}
.ban{position:fixed;left:0;right:0;top:0;z-index:2147483100;background:#7f2318;color:#fff;font-size:12px;line-height:1.3;display:flex;align-items:center;gap:6px;padding:max(4px,env(safe-area-inset-top,0px)) 5px 4px 10px;pointer-events:none}
.ban span{flex:1}
.ban button{pointer-events:auto;height:26px;padding:0 8px;border:0;border-radius:5px;background:#ffffff26;color:#fff;font-size:12px;font-weight:600;white-space:nowrap}
@media(max-width:374px){.fold{gap:5px;padding-left:6px}.bit{gap:3px}.tabs button{padding:0 3px}}
@media(min-width:700px){.tabs button{flex:0 0 auto;padding:0 14px}label.side{grid-template-columns:auto 220px;justify-content:start}label.rule{grid-template-columns:auto 74px auto;justify-content:start}label.rule span:first-child{width:220px}}
@media(hover:hover){input,select,textarea{font-size:12.5px;height:26px}textarea{height:52px}.pair .btn{height:26px}.btn:not(:disabled):hover,.fold:hover,.tog:hover{filter:brightness(1.15)}.r:hover b{text-decoration:underline}}`;

  const svg = function (d, cls) { return '<svg viewBox="0 0 16 16"' + (cls ? ' class="' + cls + '"' : '') + ' aria-hidden="true">' + d + '</svg>'; };
  const EYE = '<path d="M1.5 8S4 3.6 8 3.6 14.5 8 14.5 8 12 12.4 8 12.4 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>', CHEV = svg('<path d="M4.5 6.5L8 10l3.5-3.5"/>', 'chev');
  const GEAR = svg('<circle cx="8" cy="8" r="2.4"/><path d="M8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4"/>');
  const WORD = { ok: 'Fine', warn: 'Careful', bad: 'Problem', q: 'Not known' };
  const dot = function (c) { return '<i class="dot ' + (c || '') + '"' + (WORD[c] ? ' role="img" aria-label="' + WORD[c] + '"' : '') + '></i>'; };
  const line = function (r) { return r ? '<div class="chk ' + r[0] + '">' + dot(r[0]) + '<p><b>' + esc(r[1]) + (r[2] ? '.' : '') + '</b>' + (r[2] ? ' <span>' + esc(r[2]) + '</span>' : '') + '</p></div>' : ''; };
  const btn = function (a, text, more) { return '<button class="btn' + (more && more.main ? ' main' : '') + '" data-a="' + a + '"' + (more && more.id !== undefined ? ' data-id="' + esc(more.id) + '"' : '') + (more && more.on !== undefined ? ' aria-pressed="' + !!more.on + '"' : '') + '>' + esc(text) + '</button>'; };
  const opts = function (list, now) { return list.map(function (o) { const v = Array.isArray(o) ? o : [o, o]; return '<option value="' + esc(v[0]) + '"' + (String(v[0]) === String(now) ? ' selected' : '') + '>' + esc(v[1]) + '</option>'; }).join(''); };
  const secs = {}; // the extra parts you unfolded
  const extra = function (k, title, body) { const on = !!secs[k]; return '<button class="sh" data-a="sec" data-id="' + k + '" aria-expanded="' + on + '"><span>' + title + '</span>' + CHEV + '</button>' + (on ? '<div class="sb">' + body() + '</div>' : ''); };

  // -> [colour, sentence]
  function where(p, sit) {
    if (!p) return ['', 'Not checked yet'];
    if (p.k === 'bad') return ['', 'Torn has no player with this ID'];
    const now = Date.now(), mine = threat(p, sit.to);
    let r;
    if (p.k === 'here') r = [mine ? awake(p) ? 'bad' : 'warn' : '', 'In ' + (the(p.c) || 'another country')];
    else if (p.k === 'out') {
      const w = win(p);
      r = [mine ? 'warn' : '', 'Flying to ' + (the(p.c) || 'another country')];
      if (w) r[1] += w.from > now ? ', lands about ' + tct(w.from) + ' to ' + tct(w.to) : w.to > now ? ', could land any time up to ' + tct(w.to) : ', due to land';
    } else if (p.k === 'hosp') r = [mine ? 'warn' : '', (p.c ? 'In hospital in ' + the(p.c) : 'In hospital in Torn') + (p.u > now ? ' until ' + tct(p.u) : '')];
    else if (p.k === 'back') r = ['', 'Flying back to Torn' + (p.c ? ' from ' + the(p.c) : '')];
    else r = ['', p.k === 'home' ? 'In Torn City' : 'In jail or inactive'];
    if (p.a) r[1] += ', ' + (p.a === 'Offline' ? 'active ' + ago(p.aa) : p.a.toLowerCase() + ' now');
    return r;
  }
  // The same in two or three words, for a one-line row.
  function brief(p, sit) {
    if (!p) return 'not checked';
    const now = Date.now(), mine = threat(p, sit.to), w = p.k === 'out' && mine ? win(p) : null;
    if (p.k === 'bad') return 'unknown ID';
    if (p.k === 'here') return mine ? !p.a ? 'here' : p.a === 'Offline' ? ago(p.aa) : p.a.toLowerCase() : 'in ' + (the(p.c) || 'another country');
    if (p.k === 'out') return !mine ? 'to ' + (the(p.c) || 'another country') : w && w.from > now ? 'lands ' + tct(w.from) : 'landing';
    if (p.k === 'hosp') return 'hospital' + (p.u > now ? ' to ' + tct(p.u) : '');
    return p.k === 'back' ? 'flying home' : p.k === 'home' ? 'in Torn' : 'away';
  }
  const groups = function (id, x) { return tagsOf(id, x.c, x.st).map(function (t) { return t.indexOf('Mugged you') === 0 ? 'Mugged you' : t; }).concat(judge(x.st[id], x.c).big ? 'Active' : [], beats(id, x.c, x.f) ? 'Can beat' : []); };
  const ffTag = function (o) { return o ? '<em class="ff ' + { ok: 'can', warn: 'risk', bad: 'hard', q: '' }[o[0]] + '" title="' + o[1] + '">FF ' + (o[2] ? o[2].toFixed(2) : '?') + '</em>' : ''; };
  const aged = function (o) { return Date.now() - o[4] > 30 * DAY ? ', estimated ' + ago(o[4]) : ''; };
  const fight = function (o) { return !o ? '' : !o[2] ? 'FFScouter has no estimate for them.' : '<b>' + { ok: 'You can beat them', warn: 'Risky for you', bad: 'Too strong for you' }[o[0]] + '</b>: fair fight ' + o[2].toFixed(2) + ', about ' + esc(o[3]) + ' stats' + aged(o) + '.'; };
  // Opens Torn's attack page. You still press every button there.
  const hit = function (id) { return '<a class="btn main" target="_blank" rel="noopener" href="https://www.torn.com/page.php?sid=attack&amp;user2ID=' + encodeURIComponent(id) + '">Attack</a>'; };
  let openId = '', filter = 'All', sort = 'near', find = '', shown = 40, aims = 10, nears = 8, tab = 'trip', kind = 'trip', dash = null, pressed = 0;

  // One line per player. A tap shows the rest under it.
  function person(id, x, how) {
    const it = x.c.list[id] || {}, p = x.s.ppl[id], e = x.st[id], w = where(p, x.sit), on = openId === id && !!x.c.list[id], by = how === 'list' ? sort : '';
    const fig = !e || e.m30 == null ? '' : by === 'en' ? num(e.en) + ' en' : by === 'a30' ? num(e.a30) + ' won' : by === 'trip' ? some((e.t && e.t[x.sit.to]) || 0, 'trip') : money(e.m30);
    return '<div class="p' + (how === 'hit' ? ' go' : '') + '"><button class="r" data-a="row" data-id="' + id + '" aria-expanded="' + on + '">' + dot(w[0]) + '<span class="nm"><b>' + esc(it.n || (e && e.n) || 'Player ' + id) + '</b>' + ffTag(odds(id, x.c, x.f)) + (it.me ? '<em class="you" title="Mugged you ' + it.me[0] + 'x">' + (how === 'hit' ? it.me[0] + 'x' : 'mugged you') + '</em>' : '') + '</span><span class="s">' + esc(brief(p, x.sit)) + '</span><span class="n">' + fig + '</span></button>' + (how === 'hit' ? hit(id) : '') + (on ? detail(id, x) : '') + '</div>';
  }
  function tagger(id, x) {
    const it = x.c.list[id];
    return '<div class="acts" role="group" aria-label="Your tags">' + x.c.tags.map(function (t) { return btn('tag', t, { id: id + ':' + t, on: it.t.indexOf(t) >= 0 }); }).join('') + '<input data-c="newtag" data-id="' + id + '" placeholder="New tag" aria-label="New tag" maxlength="24" autocomplete="off" style="flex:1 1 70px;width:80px;max-width:150px;height:24px"></div>';
  }
  function history(e, it) {
    return e && e.m30 != null ? 'Mugged <b>' + money(e.m30) + '</b> in 30 days, ' + money(e.mt) + ' in total. ' + some(e.en, 'enemy', 'enemies') + '. Won ' + some(e.a30, 'fight') + ' abroad in 30 days.' + (it && it.me ? ' Mugged you ' + it.me[0] + 'x, last on ' + day(it.me[1]) + '.' : '') + (e.cs ? ' Works at a 7-star clothing store, so a mug takes 75% less.' : '') : 'Their numbers are still being checked.';
  }
  function detail(id, x) {
    const it = x.c.list[id], e = x.st[id], p = x.s.ppl[id], o = odds(id, x.c, x.f), say = function (t) { return t ? '<p>' + t + '</p>' : ''; };
    const trips = e && e.t ? Object.keys(e.t).sort(function (a, b) { return e.t[b] - e.t[a]; }).map(function (k) { return k + ' ' + e.t[k]; }).join(', ') : '';
    const seen = ((p && p.seen) || []).slice(0, 5).map(function (v) { return the(v[0]) + ' on ' + day(v[1]) + ', ' + tct(v[1]) + (v[2] - v[1] > MIN ? ' to ' + tct(v[2]) : ''); }).join('; ');
    return '<div class="more">' + say(esc(where(p, x.sit)[1]) + '.') + say(fight(o)) + say(history(e, it)) + say(trips ? 'Trips in 30 days: ' + esc(trips) + '.' : '') + say(seen ? 'You saw them in ' + esc(seen) + '.' : '') +
      say('On your list since ' + day(it.d || Date.now()) + (FROM[it.s] ? ': ' + FROM[it.s] : '') + '.' + (p ? ' Checked ' + ago(p.at) + '.' : '')) +
      tagger(id, x) + '<input data-c="note" data-id="' + id + '" value="' + esc(it.note || '') + '" placeholder="Your note" aria-label="Your note" maxlength="200" autocomplete="off">' +
      '<div class="acts">' + (canHit(x.sit) && beside(p, spot(x.sit)) ? hit(id) : '') + '<a class="btn" href="/profiles.php?XID=' + encodeURIComponent(id) + '">Profile</a>' + btn('del', 'Remove', { id: id }) + '</div></div>';
  }

  // Everything a view needs, worked out once per redraw.
  function look() {
    const c = getCfg(), s = getState(), st = getStats(), sit = situation(c, s), d = danger(c, s, sit), t = plan(c, s, sit), bag = bagCheck(c, s, sit);
    const x = { c: c, s: s, st: st, f: c.ff ? getScores() : null, sit: sit, d: d, t: t, bag: bag, v: verdict(c, s, sit, d), near: d.here.concat(d.out, d.hosp) };
    x.page = kind === 'list' ? pageState(x) : null;
    return x;
  }
  // The players on this page: known muggers, and strangers nobody looked up yet.
  function pageState(x) {
    const ids = pageIds(), wait = {}, auto = autoScan(x.sit), full = Object.keys(asked).length >= ROUND;
    const early = onPeople() && !x.s.me && x.c.on && !!myKey(); // your own status comes first
    getQueue().items.forEach(function (i) { wait[i[0]] = 1; });
    const todo = ids.filter(function (id) { return !knows(x.st[id]); }), rank = function (id) { return { bad: 0, warn: 1 }[where(x.s.ppl[id], x.sit)[0]] === undefined ? 2 : { bad: 0, warn: 1 }[where(x.s.ppl[id], x.sit)[0]]; };
    const hits = ids.filter(function (id) { return x.c.list[id] || (knows(x.st[id]) && judge(x.st[id], x.c).hit); });
    mark(hits);
    return {
      hits: hits.sort(function (a, b) { return rank(a) - rank(b) || ((x.st[b] || {}).m30 || 0) - ((x.st[a] || {}).m30 || 0); }), todo: todo.length, left: early ? todo.length : todo.filter(function (id) { return wait[id]; }).length,
      tap: early ? 0 : todo.filter(function (id) { return !wait[id] && (!auto || asked[id] || full); }).length,
    };
  }
  let cur = null;
  const kept = {};
  // Long lists redraw at most every few seconds, or at once after a tap.
  function slow(name, key, ms, make) {
    const k = kept[name], now = Date.now(), full = key + '|' + rev;
    if (k && (k.full === full && now - k.t < 30000 || (k.key === key && now - k.t < ms))) return k.html;
    kept[name] = { key: key, full: full, t: now, html: make() };
    return kept[name].html;
  }

  /* ---------- the thin line ---------- */
  const NICK = { 'United Kingdom': 'UK', 'South Africa': 'SA', 'Cayman Islands': 'Cayman', Switzerland: 'Swiss', Argentina: 'Arg' };
  const brisk = function (t) { return t.replace(/(\$\d{2,})\.\d+m/, '$1m'); }; // $35.8m becomes $35m, which is close enough here
  // -> { bits: [[colour, text], ...], go: [action, label], hot: true while you can be mugged right now }
  function headline(x) {
    const one = function (k, t, go) { return { bits: [[k, t]], go: go }; };
    if (!myKey()) return one('warn', 'Add your API key to start');
    if (!x.c.on) return one('warn', x.s.err || 'Checking is paused', ['toggle', 'Resume']);
    if (kind === 'prof') {
      const id = profId(), it = x.c.list[id], e = x.st[id], o = odds(id, x.c, x.f), j = judge(e, x.c);
      if (looking === id) return one('q', 'Checking this player\u2026');
      if (!e || e.m30 == null) return one('q', it ? 'Tracked, not checked yet' : 'Mugger? Not checked yet', ['look', 'Check']);
      return { bits: [[j.hit ? 'bad' : e.m30 >= SMALL ? 'warn' : 'ok', (j.hit ? 'Mugger: ' : 'Mugged ') + money(e.m30) + ' in 30 days']].concat(o && o[2] ? [[o[0], 'FF ' + o[2].toFixed(2)]] : [], it ? [['', 'tracked']] : []), go: it ? null : ['track', 'Track'] };
    }
    const d = x.d, me = x.sit.me, abroad = x.sit.phase === 'abroad', g = x.page;
    if (g && !(abroad && onPeople())) {
      const b = g.hits.length ? [['warn', some(g.hits.length, 'mugger') + ' on this page']] : g.left || g.tap ? [] : [['ok', 'No muggers on this page']];
      return { bits: b.concat(g.left ? [['q', 'checking ' + num(g.left)]] : g.tap && !b.length ? [['q', some(g.tap, 'player') + ' not checked']] : []), go: !g.left && g.tap ? ['scan', b.length ? 'Check ' + num(g.tap) : 'Check'] : null };
    }
    if (!d.n) return one('warn', 'Your mugger list is empty');
    if (x.sit.phase === 'back' && !dash) return one('ok', 'Flying home');
    const to = NICK[x.sit.to] || x.sit.to, n = d.here.length, hid = abroad && me.k === 'hosp', b = [];
    const lead = abroad ? '' : to + ': ';
    b.push([x.v[0], n ? abroad ? some(n, 'mugger') + ', ' + (d.up ? d.up + ' active' : 'offline') : lead + (d.up ? d.up + ' active' : n + ' offline') : d.out.length ? lead + d.out.length + ' flying in' : d.hosp.length ? lead + d.hosp.length + ' in hospital' :
      x.v[0] === 'ok' ? (abroad ? 'Clear to ' : to + ' clear to ') + tct(d.clear) : d.wait ? 'Checking ' + num(d.n - d.wait) + ' of ' + num(d.n) : x.v[1]]);
    if (hid) b.push(['ok', 'hospital to ' + tct(me.u)]);
    else if (abroad) {
      const prey = d.here.filter(function (id) { return beats(id, x.c, x.f) && beside(x.s.ppl[id], x.sit.to); }).length;
      if (prey) b.push(['ok', 'can beat ' + prey]);
    } else if (x.sit.phase === 'out') { if (me.arr) b.push(['', 'land ' + tct(me.arr)]); }
    else if (x.sit.phase === 'home') {
      const cash = cashCheck(x.c, x.s, x.sit, x.t), bag = x.bag.row;
      if (cash[0] === 'bad') b.push(['bad', brisk(cash[1].replace(' behind', '').toLowerCase())]); else if (cash[0] === 'warn') b.push(['warn', brisk(cash[1])]);
      if (bag && bag[0] === 'bad') b.push(['bad', 'no bags']); else if (bag && bag[0] === 'warn') b.push(['warn', '1 bag missing']);
    }
    if (g && g.left) b.push(['q', 'checking ' + num(g.left)]);
    return { bits: b, go: g && !g.left && g.tap ? ['scan', 'Check ' + g.tap] : null, hot: abroad && !hid && d.up > 0 };
  }

  const resume = function (c) { return !c.on && myKey() ? '<div class="acts">' + btn('toggle', 'Resume checking') + '</div>' : ''; };
  /* ---------- the parts that update by themselves ---------- */
  const PART = {
    bar: function () {
      const v = headline(cur), on = !!dash, text = v.bits.map(function (b) { return b[1]; }).join(', ');
      return '<div class="bar' + (v.hot ? ' hot' : '') + '"><button class="fold" data-a="' + (on ? 'close' : 'open') + '" aria-expanded="' + on + '" aria-label="Mugger Watch: ' + esc(text) + '">' + svg(EYE, v.bits[0][0]) +
        v.bits.map(function (b, i) { return '<span class="bit' + (i ? '' : ' main') + '">' + (i ? dot(b[0]) : '') + '<span>' + esc(b[1]) + '</span></span>'; }).join('') + '</button>' + (v.go ? btn(v.go[0], v.go[1], { main: 1 }) : '') + '<button class="tog" data-a="' + (on ? 'close' : 'open') + '" aria-expanded="' + on + '" aria-label="' + (on ? 'Minimize' : 'Open') + '">' + CHEV + '</button></div>';
    },
    state: function () {
      const x = cur, q = getQueue();
      return (x.s.err ? '<span style="color:var(--bad)">' + esc(x.s.err) + '</span> ' : '') + esc(some(x.d.n, 'mugger') + ' on your list' + (q.items.length ? ', ' + num(q.items.length) + ' left to look up' : '')) + '. Version ' + V;
    },
    msg: function () { return msg ? '<p class="msg">' + esc(msg) + '</p>' : ''; },
    page: function () { return kind === 'prof' ? PART.prof() : PART.scan(); },
    checks: function () {
      const x = cur, on = x.sit.phase === 'out' || x.sit.phase === 'abroad', home = x.sit.phase === 'home' || x.sit.phase === 'back', cool = coolCheck(x.s, x.sit);
      return (PAGE.__muggerWatch === true ? '<p class="note">Version 1.0 is still installed. Delete it, so the two don\u2019t share your API calls.</p>' : '') +
        (home ? '<label class="side">Trip to<select data-c="country">' + opts(LANDS, x.c.country) + '</select></label>' : '') + line(x.v) + resume(x.c) + (x.sit.phase === 'back' && !x.d.n ? '' : line(cashCheck(x.c, x.s, x.sit, x.t)) + line(x.bag.row)) + (cool && cool[0] !== 'ok' ? line(cool) : '') + phoneNote(x) +
        (x.s.mute && on ? '<div class="row"><span class="note">Mugger alerts are muted until you\u2019re back in Torn.</span>' + btn('unmute', 'Unmute') + '</div>' : '');
    },
    near: function () {
      const x = cur, n = x.near.length, lim = n > nears + 2 ? nears : n;
      return n ? '<h2>In ' + esc(the(x.sit.to)) + ' or on the way</h2><div class="people">' + x.near.slice(0, lim).map(function (id) { return person(id, x); }).join('') + '</div>' + (n > lim ? '<div class="acts">' + btn('nears', 'Show all ' + n) + '</div>' : '') : '';
    },
    form: function () {
      const x = cur, t = x.t;
      return extra('form', 'What you buy' + (t.it ? ': ' + esc(num(t.qty) + ' x ' + t.it[1]) : ''), function () {
        const items = [[0, t.shop.length ? 'Choose an item' : 'Prices not loaded yet']].concat(t.shop.map(function (i) { return [i[0], i[1]]; }));
        return '<label>Item<select data-c="item">' + opts(items, t.it ? t.it[0] : 0) + '</select></label><div class="form"><label>How many<input type="number" inputmode="numeric" min="1" max="999" data-c="qty" value="' + t.qty + '"></label><label>Price each<input type="number" inputmode="numeric" min="0" data-c="price" value="' + (t.price || '') + '" placeholder="Type it"></label></div>' +
          '<p class="note">' + (t.own ? 'You typed this price. Clear it to use Torn\u2019s price.' : t.it ? 'The price comes from Torn\u2019s API and can move a little.' : '') + (x.sit.me.cap ? ' You can carry ' + x.sit.me.cap + ' items.' : '') + '</p>';
      });
    },
    steps: function () {
      const x = cur, b = x.bag, w = esc(x.t.it ? x.t.what : 'your item'), there = x.sit.phase === 'abroad', to = esc(the(x.sit.to)), hid = there && x.sit.me.k === 'hosp';
      const li = function (t, more) { return '<li><span><b>' + t + '</b> ' + more + '</span></li>'; };
      return extra('steps', hid ? 'What to do in hospital' : there ? 'What to do in ' + to : 'What to do when you land', function () {
        const leave = b.out ? li('Just before the restock, use your ' + esc(nice(b.out)) + '.', 'It gets you out, so you can buy and fly home. You can\u2019t do either while you\u2019re in hospital.') : '';
        if (hid) return '<ol>' + leave + li('Out before you\u2019re ready?', b.hide ? 'Use your ' + esc(nice(b.hide)) + ' to go back in, or fly home.' : 'You have no wrong bag left, so fly home at once.') + '</ol>';
        return '<ol>' + (there ? '' : li('Have Torn open when you land.', 'Nobody can attack you for the first 15 seconds.')) + li('If ' + w + ' is in stock, buy and fly home.', 'Don\u2019t wait around with cash.') +
          (b.hide ? li('Sold out? Use your ' + esc(nice(b.hide)) + ' at once.', 'You go to hospital for 60 to 90 minutes, and nobody can attack you there.') : li('Sold out? You have no bag to self-hosp with.', 'Fly home, or wait at your own risk.')) +
          (leave || (x.sit.phase === 'home' ? li('Pack a bag to get out as well.', 'You need it just before the restock. You can\u2019t buy or fly while you\u2019re in hospital.') : '')) + '</ol>';
      });
    },
    lands: function () {
      const x = cur;
      return extra('lands', 'Where your muggers go', function () {
        return slow('lands', x.sit.to, 4000, function () {
          const m = {};
          LANDS.forEach(function (l) { m[l] = { here: 0, out: 0, hosp: 0, t: 0 }; });
          Object.keys(x.c.list).forEach(function (id) {
            const p = x.s.ppl[id], e = x.st[id];
            if (p && p.c && m[p.c] && m[p.c][p.k] !== undefined) m[p.c][p.k]++;
            if (e && e.t) Object.keys(e.t).forEach(function (l) { m[l].t += e.t[l]; });
          });
          const none = { Canada: 1, Mexico: 1, Hawaii: 1 }, order = LANDS.slice().sort(function (a, b) { return m[b].t - m[a].t || m[b].here - m[a].here; });
          return '<table><thead><tr><th>Country</th><th>There now</th><th>Flying in</th><th>Trips, 30 days</th></tr></thead><tbody>' + order.map(function (l) {
            const v = m[l], here = v.here + v.hosp;
            return '<tr' + (l === x.sit.to ? ' class="on"' : '') + '><td><button class="lk" data-a="land" data-id="' + l + '">' + l + '</button></td><td' + (here ? ' class="bad"' : '') + '>' + here + '</td><td' + (v.out ? ' class="warn"' : '') + '>' + v.out + '</td><td>' + (none[l] ? '-' : num(v.t)) + '</td></tr>';
          }).join('') + '</tbody></table><p class="note">Counts only the players on your list. Tap a country to plan a trip there.</p>';
        });
      });
    },
    ffset: function () {
      const x = cur, c = x.c, f = x.f, bad = f && f.err ? '<p class="msg bad" style="margin:0">' + esc(f.err) + '</p>' : '';
      if (c.ff && !f.stop) {
        if (tab === 'mug') return bad ? bad + '<div class="acts">' + btn('ffagain', 'Try again') + '</div>' : '';
        return '<div class="row"><b>FFScouter connected</b>' + (bad ? btn('ffagain', 'Try again') : '') + btn('ffoff', 'Disconnect') + '</div>' + bad;
      }
      return '<h2>' + (tab === 'mug' ? 'See who you can beat' : 'FFScouter') + '</h2><p class="note">FFScouter compares your battle stats with theirs, so every mugger shows whether you can beat them.</p>' + bad +
        '<span class="pair"><input type="password" data-i="ffkey" autocomplete="off" aria-label="FFScouter key" placeholder="Your FFScouter key">' + btn('ffgo', 'Connect', { main: 1 }) + '</span>' + (myKey() ? '<div class="acts">' + btn('ffsame', 'Use my Torn key') + '</div>' : '') +
        '<p class="note">Only a key you signed up with on ffscouter.com works. The one in your FF Scouter script is fine. ffscouter.com gets that key and the player IDs on your list. By connecting, you accept its current <a href="https://ffscouter.com/#data-policy" target="_blank" rel="noopener">data policy</a>.</p>';
    },
    // What stands between you and a fight right now.
    ready: function () {
      const x = cur, me = x.sit.me, r = [];
      if (!x.f || x.f.stop) return '';
      if (!x.c.on) r.push(['warn', 'Checking is paused', 'What you see may be old.']);
      if (me.k === 'hosp') r.push(['warn', 'You\u2019re in hospital until ' + tct(me.u) + ' TCT', 'You can\u2019t attack from there.']);
      else if (me.k === 'out' || me.k === 'back') r.push(['q', 'You\u2019re flying', 'You can attack once you land' + (me.arr ? ' at ' + tct(me.arr) + ' TCT' : '') + '.']);
      else if (me.k === 'away') r.push(['q', 'You can\u2019t attack right now', '']);
      else {
        if (me.en != null && me.en < 25) r.push(['warn', 'You have ' + me.en + ' energy', 'An attack takes 25.']);
        if (me.life && me.life[0] < me.life[1] / 2) r.push(['warn', 'Your life is at ' + Math.round(100 * me.life[0] / me.life[1]) + '%', 'Heal before you attack.']);
        if (me.k === 'here' && me.wal > RICH) r.push(['warn', 'You carry ' + money(me.wal), 'Buy first, then attack. If you lose, you\u2019re in hospital and can\u2019t buy or fly.']);
      }
      return r.map(function (v) { return line(v); }).join('') + resume(x.c);
    },
    prey: function () {
      const x = cur, c = x.c, f = x.f;
      if (!f || f.stop) return '';
      const go = canHit(x.sit), land = spot(x.sit), town = land ? the(land) : 'Torn';
      return slow('prey', [c.ffMax, aims, land, go, openId].join('|'), 4000, function () {
        const now = Date.now(), list = Object.keys(c.list), p = function (id) { return x.s.ppl[id]; }, young = function (id, m) { return !!p(id) && now - p(id).at < m * MIN; };
        const worth = function (id) { const e = x.st[id] || {}; return (e.m30 || 0) * (e.cs ? 0.25 : 1); };
        const all = list.filter(function (id) { return beats(id, c, f); }).sort(function (a, b) { return worth(b) - worth(a); });
        const ids = all.filter(function (id) { return beside(p(id), land) && young(id, 15); }), soon = all.filter(function (id) { return coming(p(id), land) && young(id, 30); }).slice(0, 8);
        const wait = c.on ? all.filter(function (id) { return !p(id) || (p(id).k !== 'bad' && !young(id, 15)); }).length : 0, blank = list.filter(function (id) { return !f.p[id]; }).length;
        const note = !list.length ? 'Your mugger list is empty. Open Find to fill it.' : !all.length ? (blank === list.length ? 'Waiting for scores from FFScouter.' : list.length > 2 && !list.some(function (id) { return f.p[id] && f.p[id][0]; }) ? 'FFScouter has no scores for you yet. After a new sign-up that can take 5 minutes.' : 'Nobody on your list has a score of ' + c.ffMax + ' or lower.') :
          ids.length ? 'The ones who mug the most come first.' + (go && ids.slice(0, aims).some(function (id) { return c.list[id].me; }) ? ' The red number is how often they mugged you.' : '') : 'You can beat ' + some(all.length, 'mugger') + ' on your list, but nobody is there to attack right now.';
        return '<h2>' + (ids.length ? some(ids.length, 'target') + ' in ' + town + ' now' : 'No targets in ' + town + ' now') + '</h2><p class="note">' + note + (wait ? ' Still checking where ' + num(wait) + (wait === 1 ? ' is.' : ' are.') : '') + '</p>' +
          (ids.length ? '<div class="people">' + ids.slice(0, aims).map(function (id) { return person(id, x, go ? 'hit' : ''); }).join('') + '</div>' + (ids.length > aims ? '<div class="acts">' + btn('aims', 'Show ' + Math.min(10, ids.length - aims) + ' more of ' + num(ids.length)) + '</div>' : '') : '') +
          (soon.length ? '<h2>Coming up in ' + town + '</h2><div class="people">' + soon.map(function (id) { return person(id, x); }).join('') + '</div>' : '');
      });
    },
    score: function () {
      const x = cur, c = x.c, f = x.f, n = { ok: 0, warn: 0, bad: 0, q: 0 };
      if (!f || f.stop) return '';
      let at = 0;
      Object.keys(c.list).forEach(function (id) { const o = odds(id, c, f); if (o) { n[o[0]]++; at = Math.max(at, f.p[id][3]); } });
      const cell = function (v, t) { return '<div><b>' + num(v) + '</b>' + t + '</div>'; };
      return '<div class="nums">' + cell(n.ok, 'can beat') + cell(n.warn, 'risky') + cell(n.bad, 'too strong') + cell(n.q, 'no estimate') + '</div>' +
        '<label class="rule"><span>Can beat, up to fair fight</span><input type="number" inputmode="decimal" min="1" max="10" step="0.1" data-c="ffMax" value="' + c.ffMax + '"><span></span></label>' +
        extra('score', 'What the score means', function () {
          return '<p class="note">3 means they have about half your battle stats, 3.7 about the same. Lower the limit if you lose fights.</p>' +
            '<p class="note">Scores come from <a href="https://ffscouter.com" target="_blank" rel="noopener">FFScouter</a>' + (at ? ', last checked at ' + tct(Math.min(at, Date.now())) + ' TCT' : '') + '. They are estimates from battle stats only, so weapons, armor, drugs and perks don\u2019t count. Torn doesn\u2019t show how much cash someone carries.</p>';
        });
    },
    chips: function () {
      const x = cur;
      return slow('chips', filter, 4000, function () {
        const n = { All: 0 };
        Object.keys(x.c.list).forEach(function (id) { n.All++; groups(id, x).forEach(function (t) { n[t] = (n[t] || 0) + 1; }); });
        if (!n[filter]) filter = 'All';
        const first = ['All', 'Can beat', 'Active', 'Overseas', 'Many enemies', 'Mugged you', 'Quiet'];
        return first.concat(Object.keys(n).filter(function (k) { return first.indexOf(k) < 0; }).sort()).filter(function (k) { return n[k] || k === 'All'; }).map(function (k) { return btn('filter', k + ' ' + n[k], { id: k, on: filter === k }); }).join('');
      });
    },
    list: function () {
      const x = cur;
      return slow('list', [filter, sort, find, openId, shown, x.sit.to].join('|'), 5000, function () {
        const words = find.trim().toLowerCase(), val = {
          near: function (id) { const p = x.s.ppl[id], k = threat(p, x.sit.to) ? { here: awake(p) ? 0 : 1, out: 2, hosp: 3 }[p.k] : 4; return -(k * 1e14 + (k < 4 ? 0 : Math.min(soonest(p, x.sit.to) || 9e13, 9e13))); },
          m30: function (id) { return (x.st[id] || {}).m30 || 0; }, en: function (id) { return (x.st[id] || {}).en || 0; }, a30: function (id) { return (x.st[id] || {}).a30 || 0; },
          trip: function (id) { const e = x.st[id]; return (e && e.t && e.t[x.sit.to]) || 0; },
          ff: function (id) { const o = odds(id, x.c, x.f); return o && o[2] ? -o[2] : -99; },
        }[sort], val2 = function (id) { return (x.st[id] || {}).m30 || 0; };
        let ids = Object.keys(x.c.list).filter(function (id) {
          if (words && id !== words && String(x.c.list[id].n).toLowerCase().indexOf(words) < 0 && String(x.c.list[id].note || '').toLowerCase().indexOf(words) < 0) return false;
          return filter === 'All' || groups(id, x).indexOf(filter) >= 0;
        });
        if (!ids.length) return '<p class="note">' + (x.d.n ? 'No one matches.' : 'Your list is empty. Open Find to fill it.') + '</p>';
        ids = ids.map(function (id) { return [id, val(id)]; }).sort(function (a, b) { return b[1] - a[1] || val2(b[0]) - val2(a[0]) || (x.c.list[a[0]].n < x.c.list[b[0]].n ? -1 : 1); }).map(function (v) { return v[0]; });
        return '<div class="people">' + ids.slice(0, shown).map(function (id) { return person(id, x, 'list'); }).join('') + '</div>' + (ids.length > shown ? '<div class="acts">' + btn('more', 'Show ' + Math.min(40, ids.length - shown) + ' more of ' + num(ids.length)) + '</div>' : '');
      });
    },
    progress: function () {
      const q = getQueue(), c = cur.c, left = q.items.length;
      if (!q.total) return '';
      if (q.bad >= 3) return '<h2>Stopped</h2><p class="note">Torn refused to share mug history (code ' + q.code + '). Screenshot this and send it to Claude.</p>';
      if (!left) return '<h2>Done</h2><p class="note">Looked up ' + some(q.total, 'player') + '. ' + (q.added || q.skipped ? num(q.added) + ' added, ' + num(q.skipped) + ' not mugging enough right now.' : 'All of them were already on your list.') + '</p>';
      const mins = Math.max(1, Math.round(left * 2.4 / c.perMin));
      return '<div class="row"><h2>Looking up ' + num(q.done + 1) + ' of ' + num(q.total) + '</h2>' + btn('stop', 'Stop') + '</div><span class="meter"><i style="width:' + (100 * q.done / q.total).toFixed(1) + '%"></i></span><p class="note">' + (c.on ? 'About ' + mins + ' min left. It keeps going on any Torn page.' : 'Checking is paused.') + ' ' + num(q.added) + ' added so far.</p>' + resume(c);
    },
    rules: function () {
      const c = cur.c, box = function (k, label, unit) { return '<label class="rule"><span>' + label + '</span><input type="number" inputmode="numeric" min="0" data-c="' + k + '" value="' + c[k] + '"><span>' + unit + '</span></label>'; };
      return extra('rules', 'Who counts as a mugger', function () {
        return box('big', 'Mugged in 30 days', '$ million') + box('en', 'Enemies', 'or more') + box('ab', 'Fights won abroad, 30 days', 'or more') +
          '<p class="note">A player is added when they reach the first number. They are also added when they mugged $10 million in 30 days and reach the second or third.</p>' +
          '<p class="note">Enemies alone are not enough. In early 2026 about 870 players had 100 or more, and only 1 in 3 of them mugged $70m or more in 3 months.</p>';
      });
    },
    power: function () { const c = cur.c; return '<div class="row"><b>' + (c.on ? 'Checking is on' : 'Checking is paused') + '</b>' + btn('toggle', c.on ? 'Pause checking' : 'Resume checking') + '</div>'; },
    tos: function () {
      const c = cur.c, own = c.ff && c.ffKey;
      if (secs.tos === undefined) secs.tos = !myKey(); // shown while you still have to enter a key
      return extra('tos', 'What happens with your key and data', function () {
        return '<table class="tos"><tbody><tr><td>Data storage</td><td>Only on this device' + (c.ff ? '. FFScouter keeps its own records, listed in its data policy' : '') + '</td></tr><tr><td>Data sharing</td><td>' + (c.ff ? 'FFScouter gets the player IDs on your list. Nobody else gets anything' : 'Nobody') + '</td></tr><tr><td>Purpose of use</td><td>Your own trips and fights</td></tr>' +
          '<tr><td>Key storage and sharing</td><td>Only on this device. Your Torn key is sent only to api.torn.com' + (c.ff && !own ? ' and ffscouter.com' : '') + (own ? '. Your FFScouter key is sent only to ffscouter.com' : '') + '</td></tr><tr><td>Key access level</td><td>Limited. A Public key works without cash, blood bags and your attack log</td></tr></tbody></table>';
      });
    },
    scan: function () {
      const x = cur, g = x.page || { hits: [], left: 0, tap: 0, todo: 0 };
      const note = g.left ? 'Looking up ' + some(g.left, 'stranger') + '. Muggers get added to your list.' : g.tap ? some(g.tap, 'player') + (g.tap === 1 ? ' hasn\u2019t' : ' haven\u2019t') + ' been looked up yet.' : 'Everyone on this page has been looked up.';
      return (g.hits.length ? '<div class="people">' + g.hits.map(function (id) { return x.c.list[id] ? person(id, x) : '<div class="p"><p class="note" style="padding:6px 0">' + esc(x.st[id].n) + ' was removed from your list by you</p></div>'; }).join('') + '</div>' : '') +
        '<div class="row"><span class="note">' + note + '</span>' + (!g.left && g.tap ? btn('scan', 'Check ' + some(g.tap, 'player'), { main: 1 }) : '') + '</div>';
    },
    prof: function () {
      const x = cur, id = profId(), it = x.c.list[id], e = x.st[id], o = odds(id, x.c, x.f), t = e && e.t && e.t[x.c.country];
      return '<p>' + (looking === id ? 'Checking\u2026' : e && e.m30 != null ? history(e, it) + (t ? ' ' + some(t, 'trip') + ' to ' + esc(the(x.c.country)) + '.' : '') : 'Look up their mug history and enemies.') + '</p>' + (o ? '<p>' + fight(o) + '</p>' : '') + (it ? tagger(id, x) : '') +
        '<div class="acts">' + (looking === id ? '' : btn('look', e ? 'Check again' : 'Check', { main: !e })) + (it ? btn('del', 'Stop tracking', { id: id }) : btn('track', 'Track', { id: id })) + '</div>';
    },
  };

  /* ---------- the panel under the line ---------- */
  const part = function (k) { return '<section data-r="' + k + '"></section>'; };
  const TABS = {
    page: function () { return part('page'); },
    trip: function () { return part('checks') + part('near') + part('form') + part('steps') + part('lands'); },
    mug: function () { return part('ffset') + part('ready') + part('prey') + part('score'); },
    list: function () {
      return '<section><div class="form"><input type="search" data-i="find" value="' + esc(find) + '" placeholder="Name, ID or note" aria-label="Search" autocomplete="off"><select data-i="sort" aria-label="Sort by">' + opts([['near', 'Closest danger'], ['m30', 'Mugged in 30 days'], ['en', 'Enemies'], ['a30', 'Fights won abroad'], ['trip', 'Trips to your country']].concat(getCfg().ff ? [['ff', 'Easiest to beat']] : []), sort) + '</select></div><div class="chips" data-r="chips"></div><div data-r="list"></div></section>';
    },
    find: function () {
      const src = function (title, note, action) { return '<div class="row"><p><b>' + title + '</b><br><span class="note">' + note + '</span></p>' + action + '</div>'; };
      return part('progress') + '<section>' + src('Everyone who mugged you', 'From your attack log', btn('mine', 'Import')) +
        src('The 250 biggest muggers', 'Glasnost\u2019s ranking of early 2026, about ' + Math.round(600 / getCfg().perMin) + ' min', btn('top', 'Check')) + src('Your Torn enemies list', 'Only the ones who mug are added', btn('enemies', 'Check')) + '</section>' +
        '<section><span class="pair"><textarea data-i="ids" aria-label="Player IDs, profile links or a copied forum list" placeholder="Player IDs, profile links or a copied forum list"></textarea>' + btn('ids', 'Add') + '</span><span class="pair"><input data-i="fac" aria-label="Faction ID or link" placeholder="Faction ID or link" autocomplete="off">' + btn('fac', 'Check') + '</span></section>' + part('rules');
    },
    set: function () {
      const c = getCfg(), tick = function (k, text) { return '<label class="tick"><input type="checkbox" data-c="' + k + '"' + (c[k] ? ' checked' : '') + '>' + text + '</label>'; };
      return '<section><span class="pair"><input type="password" data-i="key" autocomplete="off" aria-label="Torn API key" placeholder="' + (myKey() ? 'Torn key is set. Paste to replace' : 'Paste a Limited Torn key') + '">' + btn('key', 'Save') + '</span></section>' + part('tos') + part('ffset') +
        '<section><h2>Alerts</h2>' + tick('al', 'Active muggers on a trip') + (c.ff ? tick('soft', 'Leave out the ones I can beat') : '') + tick('sound', 'Sound and vibration') + (app() ? tick('lock', 'Alerts on a locked phone') : '') +
        '<p class="note">You get one shortly before you land. After that only when someone new is active there while you carry more than $2 million, at most every 10 minutes. You also get one before your hospital time abroad ends.' +
        (app() ? ' For the locked phone, keep Torn open for a few seconds after take-off or going into hospital, until you see \u201cPhone alert set\u201d. ' + (c.lock ? '' : 'While this is off, alerts only work with Torn open. ') : ' On a PC, alerts only work while Torn is open.') + '</p>' + (window.Notification && !window.flutter_inappwebview ? '<div class="acts">' + btn('notif', 'Allow PC notifications') + '</div>' : '') + '</section>' +
        '<section><h2>Show the line on</h2>' + tick('onProf', 'Profiles') + tick('onLists', 'Faction, search and bounty pages') + '</section>' +
        '<section><div data-r="power"></div>' + tick('auto', 'Look up strangers on the people list abroad') + '<div class="form"><label>Calls a minute<input type="number" inputmode="numeric" min="5" max="80" data-c="perMin" value="' + c.perMin + '"></label><label>Spare cash, %<input type="number" inputmode="numeric" min="0" max="50" data-c="spare" value="' + c.spare + '"></label></div><p class="note">Torn allows 100 calls a minute across all your scripts. Checking only runs while Torn is open.</p></section>' +
        '<section><div class="row"><p><b>Phone and PC</b><br><span class="note">Each keeps its own list. Your keys are not in the backup.</span></p>' + btn('copy', 'Copy backup') + '</div><span class="pair"><textarea data-i="back" aria-label="Restore a backup" placeholder="Paste a backup here"></textarea>' + btn('back', 'Restore') + '</span></section>';
    },
  };
  const toTop = function () { const n = dash && dash.b.querySelector('.in'); if (n) n.scrollTop = 0; };
  function setTab(t) {
    tab = t;
    if (!dash) return;
    Array.prototype.forEach.call(dash.b.querySelectorAll('[role=tab]'), function (n) { n.setAttribute('aria-selected', String(n.getAttribute('data-id') === t)); });
    dash.b.querySelector('main').innerHTML = '<div data-r="msg" role="status"></div>' + TABS[t]();
    toTop();
    draw(true);
  }
  function openDash(t) {
    const own = kind === 'trip' ? '' : 'page';
    if (!hosts.panel) return;
    if (!dash) {
      const n = document.createElement('div');
      dash = hosts.panel; n.className = 'in'; msg = '';
      n.innerHTML = '<div class="tabs" role="tablist">' + (own ? [['page', kind === 'prof' ? 'Player' : 'This page']] : []).concat([['trip', 'Trip'], ['mug', 'Targets'], ['list', 'Muggers'], ['find', 'Find'], ['set', GEAR]]).map(function (v) { return '<button role="tab" aria-selected="false" data-a="tab" data-id="' + v[0] + '"' + (v[0] === 'set' ? ' aria-label="Settings"' : '') + '>' + v[1] + '</button>'; }).join('') + '</div><main></main><div class="foot" data-r="state"></div>';
      dash.b.firstChild.appendChild(n);
      if (!t) t = !myKey() ? 'set' : own || (Object.keys(getCfg().list).length ? tab === 'mug' || tab === 'list' ? tab : 'trip' : 'find');
    }
    if (t) setTab(t);
  }
  function closeDash() {
    if (!dash) return;
    dash.b.querySelector('.in').remove();
    dash = null;
  }
  // Open or minimized: remembered for each kind of page.
  const keepOpen = function (v) { editCfg(function (c) { c.open = Object.assign({}, c.open); c.open[kind] = v; }); };

  /* ---------- drawing ---------- */
  const hosts = {};
  function host(name) { // its own shadow root, so Torn's styles and ours never mix
    const h = document.createElement('div'), r = h.attachShadow({ mode: 'open' }), st = document.createElement('style'), b = document.createElement('div');
    h.className = 'mugw2 mugw2-' + name; st.textContent = CSS; b.className = 'mw';
    r.appendChild(st); r.appendChild(b);
    b.addEventListener('pointerdown', function () { pressed = Date.now(); });
    b.addEventListener('click', onClick); b.addEventListener('change', onChange); b.addEventListener('input', onInput);
    b.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); if (e.key === 'Escape' && dash) { DO.close(); draw(true); } });
    return { h: h, b: b };
  }
  function put(el, html) {
    if (el._h === html) return;
    const now = el.getRootNode().activeElement, inside = now && el.contains(now);
    if (inside && /^(INPUT|SELECT|TEXTAREA)$/.test(now.tagName)) return;
    const a = inside ? now.getAttribute('data-a') : '', id = inside ? now.getAttribute('data-id') : '';
    el._h = html; el.innerHTML = html;
    if (a) { const n = Array.prototype.filter.call(el.querySelectorAll('[data-a]'), function (v) { return v.getAttribute('data-a') === a && v.getAttribute('data-id') === id; })[0] || (/^(open|close)$/.test(a) && el.querySelector('.tog')); if (n) n.focus({ preventScroll: true }); }
  }
  function draw(force) {
    if (force !== true && Date.now() - pressed < 700) return; // do not redraw under a finger
    if (force === true) Object.keys(kept).forEach(function (k) { delete kept[k]; });
    banner();
    if (!hosts.panel || !hosts.panel.h.isConnected) return;
    cur = look();
    Array.prototype.forEach.call(hosts.panel.b.querySelectorAll('[data-r]'), function (el) { put(el, PART[el.getAttribute('data-r')]()); });
  }
  let ban = null;
  // A mugger alert leaves by itself after 15 seconds on screen. The line on the page keeps showing who is there.
  function banner() {
    const s = getState(), text = s.banner;
    if (ban && (!text || ban.t !== text)) { ban.h.remove(); ban = null; }
    if (!text) return;
    if (ban && ban.h.isConnected) {
      if (document.hidden) ban.at = Date.now();
      else if (s.rank === 2 && Date.now() - ban.at > 15000) { DO.seen(); ban.h.remove(); ban = null; }
      return;
    }
    ban = host('ban'); ban.t = text; ban.at = Date.now();
    ban.b.innerHTML = '<div class="ban" role="alert"><span>' + esc(text) + '</span>' + (s.rank === 2 ? '<button data-a="mute">Mute trip</button>' : '') + '<button data-a="seen">OK</button></div>';
    document.body.appendChild(ban.h);
  }

  /* ---------- where it goes on the page ---------- */
  const profId = function () { return (at(/^\/profiles\.php/i) && (location.search.match(/XID=(\d+)/i) || [])[1]) || ''; };
  const pageRoot = function () { return document.querySelector('.content-wrapper') || document.querySelector('#mainContainer'); };
  function links() {
    const root = pageRoot(), me = String((getState().me || {}).id || '');
    return root ? Array.prototype.map.call(root.querySelectorAll('a[href*="XID="]'), function (a) { return [(a.getAttribute('href').match(/XID=(\d+)/) || [])[1], a]; }).filter(function (v) { return v[0] && v[0] !== me; }) : [];
  }
  const pageIds = function () { const o = {}; links().forEach(function (v) { o[v[0]] = 1; }); return Object.keys(o); };
  function mark(hits) { links().forEach(function (v) { const w = hits.indexOf(v[0]) >= 0 ? '1px solid #e5575a' : ''; if (v[1].style.outline !== w) v[1].style.outline = w; }); }
  // Everyone on the people list abroad is in your country, so a listed mugger there needs no first check.
  const born = Date.now(), asked = {}, ROUND = 60;
  const autoScan = function (sit) { const c = getCfg(); return c.auto && c.on && !!myKey() && onPeople() && sit.phase === 'abroad' && !!sit.me.c; };
  function seeHere(ids, land) {
    const c = getCfg(), s = getState(), late = ids.filter(function (id) { const p = s.ppl[id]; return c.list[id] && (!p || (p.at < born && !(p.c === land && (p.k === 'here' || p.k === 'hosp')))); });
    if (late.length) editState(function (n) { late.forEach(function (id) { n.ppl[id] = Object.assign({ f: 0, aa: 0, seen: [] }, n.ppl[id], { k: 'here', c: land, a: '', pl: '', u: 0, fl: 0, at: born, g: born }); }); });
  }
  function scanPeople(sit) {
    const ids = pageIds(), st = getStats();
    if (sit.phase === 'abroad' && sit.me.c) seeHere(ids, sit.me.c);
    if (!autoScan(sit)) return;
    const todo = ids.filter(function (id) { return !asked[id] && !knows(st[id]); }).slice(0, Math.max(0, ROUND - Object.keys(asked).length));
    if (todo.length) { todo.forEach(function (id) { asked[id] = 1; }); enqueue(todo, 'page'); }
  }
  // Which line this page gets: 'prof' on a profile, 'list' where players are listed, 'trip' for your own trip, or none.
  function kindOf(c, sit) {
    const id = profId(), going = sit.phase === 'out' || sit.phase === 'abroad';
    if (id) return c.onProf && Number(id) !== (getState().me || {}).id ? 'prof' : '';
    if (onPeople() || (c.onLists && onLists() && !onTravel())) { if (pageIds().length) return 'list'; }
    return onTravel() || (going && (onHome() || onPeople())) ? 'trip' : '';
  }
  function place() {
    const root = pageRoot();
    if (!root) return;
    const c = getCfg(), sit = situation(c, getState()), k = kindOf(c, sit);
    let o = hosts.panel;
    if (onPeople()) scanPeople(sit);
    if (!k) { if (o && o.h.isConnected) { closeDash(); o.h.remove(); } return; }
    if (!o) { o = hosts.panel = host('panel'); o.b.innerHTML = '<div class="box"><div data-r="bar"></div></div>'; kind = ''; }
    if (!o.h.isConnected) root.insertBefore(o.h, root.firstChild);
    if (k !== kind) { closeDash(); kind = k; openId = ''; if ((c.open || {})[k]) openDash(); }
  }

  /* ---------- taps ---------- */
  let looking = '';
  function toClipboard(text) {
    const pda = window.flutter_inappwebview;
    if (pda && pda.callHandler) return Promise.resolve(pda.callHandler('copyToClipboard', text));
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return Promise.reject(new Error('no clipboard'));
  }
  const field = function (k) { return dash.b.querySelector('[data-i="' + k + '"]'); };
  const DO = {
    open: function (id) { openDash(id); keepOpen(1); },
    close: function () { closeDash(); keepOpen(0); },
    tab: function (id) { msg = ''; setTab(id); },
    sec: function (id) { secs[id] = !secs[id]; },
    seen: function () { editState(function (s) { s.banner = ''; s.rank = 0; }); },
    mute: function () { editState(function (s) { s.mute = 1; s.banner = ''; s.rank = 0; }); },
    unmute: function () { editState(function (s) { s.mute = 0; }); },
    ffgo: function () {
      const k = field('ffkey').value.trim();
      if (!/^[A-Za-z0-9]{16}$/.test(k)) { msg = 'An FFScouter key is 16 letters and numbers.'; toTop(); return; }
      connect(k); toTop();
    },
    ffsame: function () { connect(''); toTop(); },
    ffagain: function () { editScores(function (s) { s.err = ''; s.hold = 0; s.stop = 0; s.at = 0; }); scores(); },
    ffoff: function () { editCfg(function (c) { c.ff = false; c.ffKey = ''; c.soft = false; }); save(SCORES, JSON.parse(SCORES0S)); if (sort === 'ff') sort = 'near'; setTab(tab); msg = 'FFScouter is disconnected. Its key and scores are gone from this device.'; },
    aims: function () { aims += 10; },
    nears: function () { nears = 999; },
    toggle: function () { editCfg(function (c) { c.on = !c.on; }); editState(function (s) { s.hold = 0; s.err = ''; }); },
    row: function (id) { openId = openId === id ? '' : id; },
    land: function (id) { if (situation(getCfg(), getState()).phase === 'out') return; editCfg(function (c) { c.country = id; }); toTop(); },
    filter: function (id) { filter = id; shown = 40; },
    more: function () { shown += 40; },
    del: function (id) { const n = (getCfg().list[id] || {}).n || id; drop(id); if (openId === id) openId = ''; if (dash) msg = n + ' removed. Checks won\u2019t add them again.'; },
    track: function (id) { const i = id || profId(); add([[i, (getStats()[i] || {}).n || '']], 'ids'); if (!getStats()[i]) DO.look(); },
    tag: function (v) {
      const id = v.split(':')[0], t = v.slice(id.length + 1);
      editCfg(function (c) {
        const it = c.list[id], i = it.t.indexOf(t);
        if (i >= 0) it.t.splice(i, 1); else it.t.push(t);
        // a tag you made disappears once nobody has it
        c.tags = c.tags.filter(function (n) { return CFG0.tags.indexOf(n) >= 0 || Object.keys(c.list).some(function (k) { return c.list[k].t.indexOf(n) >= 0; }); });
      });
    },
    look: function () {
      const id = profId();
      if (!myKey()) { openDash('set'); return; }
      looking = id;
      lookup(id, true).catch(function (e) { if (!e || e.code === undefined) boom('profile', e); }).then(function () { return getCfg().ff ? scores([id]) : 0; }).then(function () { looking = ''; draw(true); });
    },
    scan: function () { if (!myKey()) { openDash('set'); return; } enqueue(pageIds().filter(function (id) { return !knows(getStats()[id]); }), 'page'); },
    mine: function () { importMine(); toTop(); },
    enemies: function () { importEnemies(); toTop(); },
    top: function () { enqueue(TOP.split(','), 'top'); msg = ''; toTop(); },
    fac: function () { importFaction(field('fac').value); toTop(); },
    ids: function () {
      const ids = idsIn(field('ids').value);
      toTop();
      if (!ids.length) { msg = 'Type a player ID, for example 1234567.'; return; }
      const n = add(ids.map(function (i) { return [i, '']; }), 'ids');
      enqueue(ids, 'ids'); field('ids').value = ''; msg = some(n, 'player') + ' added.' + (n < ids.length ? ' The rest were already on your list.' : '');
    },
    stop: function () { editQueue(function (q) { q.items = []; q.total = q.done; }); },
    key: function () {
      const k = field('key').value.trim();
      if (!/^[A-Za-z0-9]{16}$/.test(k)) { msg = 'A Torn key is 16 letters and numbers.'; return; }
      editCfg(function (c) { c.key = k; c.on = true; });
      editState(function (s) { s.err = ''; s.hold = 0; s.lv = 0; s.single = 0; s.me = null; });
      delete secs.tos;
      setTab('set'); msg = Object.keys(getCfg().list).length ? 'Key saved.' : 'Key saved. Now open Find to fill your list.';
    },
    notif: function () { Notification.requestPermission().then(function (r) { toTop(); tell(r === 'granted' ? 'Notifications are on.' : 'Your browser is blocking notifications.'); }); },
    copy: function () {
      const c = getCfg(), o = {};
      ['list', 'skip', 'buy', 'country', 'spare', 'big', 'en', 'ab', 'tags', 'ffMax'].forEach(function (k) { o[k] = c[k]; });
      toClipboard('MW2.' + btoa(unescape(encodeURIComponent(JSON.stringify(o))))).then(function () { toTop(); tell('Backup copied. Open Torn on the other device and restore it there.'); }, function () { toTop(); tell('Your browser blocked copying.'); });
    },
    back: function () {
      let o = null;
      toTop();
      try { o = JSON.parse(decodeURIComponent(escape(atob(field('back').value.trim().replace(/^MW2\./, ''))))); } catch (e) { o = null; }
      if (o && o.list) Object.keys(o.list).forEach(function (id) { if (!/^\d{1,9}$/.test(id)) delete o.list[id]; });
      if (!o || !o.list) { msg = 'That isn\u2019t a Mugger Watch backup. Copy it again and paste all of it.'; return; }
      const before = Object.keys(getCfg().list).length;
      editCfg(function (c) { const l = Object.assign({}, o.list, c.list); Object.assign(c, o); c.list = l; Object.keys(l).forEach(function (id) { delete c.skip[id]; }); });
      field('back').value = ''; msg = 'Backup restored. ' + some(Object.keys(getCfg().list).length - before, 'new player') + '.';
    },
  };
  function onClick(e) {
    const b = e.target.closest('[data-a]');
    if (!b || b.disabled) return;
    try { DO[b.getAttribute('data-a')](b.getAttribute('data-id')); ahead(); draw(true); } catch (x) { boom('button', x); }
  }
  function onChange(e) {
    const t = e.target, k = t.getAttribute('data-c');
    if (!k) return;
    const sit = situation(getCfg(), getState()), n = Math.max(0, Math.round(Number(t.value) || 0));
    editCfg(function (c) {
      const b = c.buy[sit.to] = c.buy[sit.to] || {};
      if (k === 'country') c.country = t.value;
      else if (t.type === 'checkbox') c[k] = t.checked;
      else if (k === 'ffMax') t.value = c.ffMax = Math.max(1, Math.min(10, Math.round((Number(t.value) || 3) * 100) / 100));
      else if (k === 'note') { if (c.list[t.getAttribute('data-id')]) c.list[t.getAttribute('data-id')].note = t.value; }
      else if (k === 'newtag') {
        const v = t.value.trim().replace(/[:|]/g, ' '), it = c.list[t.getAttribute('data-id')];
        if (v && it) { const same = c.tags.filter(function (x) { return x.toLowerCase() === v.toLowerCase(); })[0]; if (!same) c.tags.push(v); if (it.t.indexOf(same || v) < 0) it.t.push(same || v); }
      }
      else if (k === 'item') { b.id = n; delete b.price; }
      else if (k === 'qty') { if (n) b.qty = n; else delete b.qty; }
      else if (k === 'price') { if (n) b.price = n; else delete b.price; }
      else if (k === 'perMin') t.value = c.perMin = Math.max(5, Math.min(80, n || 40));
      else if (k === 'spare') t.value = c.spare = Math.min(50, n);
      else c[k] = n;
    });
    if (k === 'lock') setTab(tab);
    ahead(); t.blur(); draw(true);
  }
  function onInput(e) {
    const k = e.target.getAttribute('data-i');
    if (k === 'find') { find = e.target.value; shown = 40; draw(true); }
    if (k === 'sort') { sort = e.target.value; e.target.blur(); draw(true); }
  }

  restore().then(function () {
    if (getState().ver !== V) editState(function (n) { n.ver = V; n.banner = ''; n.rank = 0; n.alerts = {}; }); // alerts from an older version are out of date
    // Opening the travel page means you want to know now, so read your own status straight away.
    const s = getState();
    if ((onTravel() || onPeople()) && s.me && Date.now() - s.me.at > 10000) editState(function (n) { n.me.at = 0; });
    const tick = function () { try { place(); draw(); } catch (e) { boom('drawing', e); } };
    tick(); setInterval(tick, 1000); loop();
  });
  }
})();
// ===== END OF MUGGER WATCH 2.3.0 (if you can see this line, the whole script was copied) =====
