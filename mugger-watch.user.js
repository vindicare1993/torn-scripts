// ==UserScript==
// @name         Torn Mugger Watch
// @namespace    torn.muggerwatch
// @version      2.2.0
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
  const V = '2.2.0';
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
  const CFG0 = { key: '', list: {}, skip: {}, country: 'Japan', buy: {}, spare: 5, perMin: 40, sound: true, on: true, big: 50, en: 100, ab: 5, tags: ['Buy mugger', 'Overseas'], ff: false, ffKey: '', ffMax: 3, al: true, soft: false, auto: true, lock: true };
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
    if (!myKey()) return ['warn', 'Add your API key to start', 'Open the dashboard, then Settings.'];
    if (!c.on) return ['warn', 'Checking is paused', s.err || 'What you see may be old.'];
    if (!d.n) return ['warn', 'Your mugger list is empty', 'Open the dashboard, then Find.'];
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
  const CSS = `
:host{all:initial;display:block;margin:0 0 10px}
*{box-sizing:border-box;min-width:0}
.mw{--bg:#050b1a;--pan:#0b1733;--deep:#081127;--line:#1c2c52;--line2:#2f4478;--ink:#eef3ff;--ink2:#b9c5e0;--ink3:#93a4cb;--blue:#4b97ee;--good:#56d394;--care:#f6c65b;--bad:#ff8f8f;
  color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;text-align:left;-webkit-text-size-adjust:100%}
h1,h2,p,ol{margin:0;padding:0}
a{color:#9cc8ff}
button,input,select,textarea{font:inherit;color:inherit;margin:0}
button{cursor:pointer}
:focus-visible{outline:2px solid #9cc8ff;outline-offset:2px}
.card{background:linear-gradient(180deg,#0d1a3a,#0a1530);border:1px solid var(--line);border-radius:12px;padding:14px;display:grid;gap:12px;align-content:start}
.card:empty,[data-r]:empty{display:none}
h2{font-size:17px;font-weight:600;line-height:1.25}
.note{color:var(--ink2);font-size:14px}
.btn{min-height:44px;padding:0 14px;border:1px solid var(--line2);border-radius:9px;background:#14224a;font-size:15px;font-weight:500;color:var(--ink);white-space:nowrap}
.btn.main{background:#5a48d6;border-color:#5a48d6;color:#fff;font-weight:600}
.btn[aria-pressed=true]{background:#2b3d80;border-color:#7d92e0;color:#fff}
.btn:disabled{opacity:.5;cursor:default}
.head{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;justify-content:space-between}
.head b{font-size:16px;font-weight:650}
.top{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:end}.top b{font-size:16px;font-weight:650;align-self:center}
.acts{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
input,select,textarea{width:100%;min-height:44px;border:1px solid var(--line2);border-radius:9px;background:var(--deep);color:var(--ink);font-size:16px;padding:0 10px}
textarea{padding:10px;height:88px;resize:vertical}
input::placeholder,textarea::placeholder{color:var(--ink3)}
input[type=checkbox]{width:22px;min-height:22px;height:22px;accent-color:#8f7bf2;flex:none}
label{display:grid;gap:4px;font-size:14px;color:var(--ink2)}
label.tick{display:flex;gap:10px;align-items:center;font-size:15px;color:var(--ink)}
.form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.chk{display:grid;grid-template-columns:24px minmax(0,1fr);gap:0 10px;align-items:start}
.chk svg{width:22px;height:22px;margin-top:1px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;color:var(--ink3)}
.chk b{display:block;font-weight:600}
.chk span{display:block;color:var(--ink2);font-size:14px}
.chk.ok svg{color:var(--good)}.chk.warn svg{color:var(--care)}.chk.bad svg{color:var(--bad)}
.chk.big{padding:12px;border-radius:10px;border:1px solid var(--line2);background:var(--deep)}
.chk.big b{font-size:18px;line-height:1.3}
.chk.big.ok{background:#0b2a24;border-color:#2a6a4b}.chk.big.warn{background:#33270c;border-color:#80631f}.chk.big.bad{background:#3d1520;border-color:#93404c}
.mini{display:flex;width:100%;height:44px;align-items:center;justify-content:space-between;gap:10px;padding:0 12px;border-radius:9px;border:1px solid var(--line2);background:var(--deep);font-size:14px;font-weight:600;overflow:hidden}
.mini span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.mini i{font-style:normal;font-weight:500;font-size:14px;color:var(--ink2);flex:none}
.mini.ok{background:#0b2a24;border-color:#2a6a4b}.mini.warn{background:#33270c;border-color:#80631f}.mini.bad{background:#3d1520;border-color:#93404c}
.people{display:grid}
.p{border-top:1px solid var(--line)}
.p:first-child{border-top:0}
.prow{display:grid;width:100%;grid-template-columns:62px minmax(0,1fr) auto;gap:0 10px;align-items:start;padding:10px 0;border:0;background:none;text-align:left}
.st{font-size:13px;font-weight:600;color:var(--ink3);padding-top:2px}
.st.bad{color:var(--bad)}.st.warn{color:var(--care)}
.who b{font-weight:600;margin-right:6px;overflow-wrap:anywhere}
.who small,.fig small{display:block;font-size:13px;color:var(--ink2);line-height:1.4}
.fig{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.fig b{font-weight:600}
.tag{display:inline-block;margin:0 4px 3px 0;padding:0 7px;border-radius:6px;background:#1c2d5c;color:#d5e0fa;font-size:12px;line-height:20px;white-space:nowrap}
.tag.hot{background:#5b1f2b;color:#ffd5d5}.tag.dim{background:#182341;color:var(--ink3)}
.tag.can{background:#12492f;color:#baf5d3}.tag.risk{background:#4c3a0e;color:#ffe3a0}.tag.hard{background:none;box-shadow:inset 0 0 0 1px #93404c;color:#ffb9b9}
a.btn{display:inline-flex;align-items:center;justify-content:center;text-decoration:none}
.p.go{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 10px;align-items:center}.prow.one{grid-template-columns:minmax(0,1fr)}
.more{padding:2px 0 14px;display:grid;gap:12px}
.nums{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.nums div{font-size:13px;color:var(--ink2);line-height:1.35}
.nums b{display:block;font-size:17px;font-weight:650;color:var(--ink);font-variant-numeric:tabular-nums}
.chips{display:flex;gap:8px;overflow-x:auto;padding:2px 0 4px;scrollbar-width:none}
.chips .btn{flex:none;font-size:14px;padding:0 12px}
table{width:100%;border-collapse:collapse;font-size:14px}
th{font-weight:500;color:var(--ink3);text-align:right;padding:0 0 6px 8px;font-size:13px;line-height:1.3;vertical-align:bottom}
td{border-top:1px solid var(--line);padding:0 0 0 8px;text-align:right;font-variant-numeric:tabular-nums}
th:first-child,td:first-child{text-align:left;padding-left:0}
td .btn{border:0;background:none;padding:0;min-height:44px;text-align:left;font-size:15px;white-space:normal;color:var(--ink)}
tr.on .btn{font-weight:650;color:#c3b8ff}
td.bad{color:var(--bad);font-weight:650}td.warn{color:var(--care);font-weight:650}
.meter{display:block;height:6px;border-radius:3px;background:#1a2a55;margin:3px 0 0 auto;overflow:hidden;width:100%}
.meter i{display:block;height:100%;border-radius:0 3px 3px 0;background:var(--blue);min-width:2px}
ol{list-style:none;display:grid;gap:10px;counter-reset:n}
ol li{counter-increment:n;display:grid;grid-template-columns:26px minmax(0,1fr);gap:10px;color:var(--ink2)}
ol li::before{content:counter(n);width:26px;height:26px;border-radius:50%;background:#2b3d80;color:#fff;font-weight:650;font-size:14px;display:grid;place-items:center}
ol b{color:var(--ink);font-weight:600}
.src{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;align-items:center;padding-top:12px;border-top:1px solid var(--line)}
.src:first-of-type{border-top:0;padding-top:0}
.src b{font-weight:600}.src .note{display:block}
.src.wide{grid-template-columns:minmax(0,1fr)}
.pair{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px}
.rule{grid-template-columns:minmax(0,1fr) 84px 66px;gap:10px;align-items:center;font-size:15px;color:var(--ink)}
.rule span:last-child{color:var(--ink2);font-size:14px}
.tos td{text-align:left;padding:8px 8px 8px 0;color:var(--ink2);vertical-align:top}
.msg{background:#14224a;border:1px solid var(--line2);border-radius:10px;padding:10px 12px;font-size:14px}
.dash{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;background:var(--bg)}
.dash header,.dash main{max-width:1080px;margin:0 auto;padding-left:max(14px,env(safe-area-inset-left,0px));padding-right:max(14px,env(safe-area-inset-right,0px))}
.dash header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:max(14px,env(safe-area-inset-top,0px));padding-bottom:10px}
.dash h1{font-size:24px;font-weight:650;line-height:1.15}
.dash main{display:grid;gap:12px;padding-top:12px;padding-bottom:110px}
.tabs{position:sticky;top:0;z-index:2;background:#060d20;border-bottom:1px solid var(--line)}
.tabs div{max-width:1080px;margin:0 auto;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:2px;padding:4px 6px}
.tabs button{border:0;background:none;color:var(--ink2);min-height:44px;border-radius:9px;font-size:15px;font-weight:500;padding:0 2px}
.tabs button[aria-selected=true]{background:#1f3164;color:#fff}
.cols,.col{display:grid;gap:12px;align-content:start}
@media(min-width:900px){.cols{grid-template-columns:repeat(2,minmax(0,1fr))}.nums{grid-template-columns:repeat(6,minmax(0,1fr))}}
@media(max-width:380px){.tabs button{font-size:14px}.form{grid-template-columns:minmax(0,1fr)}.prow{grid-template-columns:56px minmax(0,1fr) auto}}
@media(hover:hover){.btn:not(:disabled):hover,.mini:hover{filter:brightness(1.15)}.prow:hover .who b{text-decoration:underline}}
.ban{position:fixed;left:0;right:0;top:0;z-index:2147483100;background:#8f2416;color:#fff;font-weight:600;display:flex;align-items:center;gap:10px;padding:max(8px,env(safe-area-inset-top,0px)) 12px 8px;pointer-events:none}
.ban span{flex:1}.ban button{pointer-events:auto;min-height:40px;padding:0 16px;border:0;border-radius:8px;background:#fff;color:#7a1d10;font-weight:650;white-space:nowrap}
.ban button.alt{background:none;color:#fff;box-shadow:inset 0 0 0 1px #ffffff99;padding:0 12px;font-weight:600}`;

  const ICONS = {
    ok: '<path d="M4 10.8l4 4 8-9.3"/>',
    warn: '<path d="M10 3.2L18 17H2z"/><path d="M10 8.2v4M10 14.5v.1"/>',
    bad: '<circle cx="10" cy="10" r="7.6"/><path d="M10 6v5M10 13.8v.1"/>',
    q: '<circle cx="10" cy="10" r="7.6"/><path d="M7.9 7.9a2.2 2.2 0 1 1 3.1 2c-.7.3-1 .8-1 1.4M10 13.9v.1"/>',
  };
  const WORD = { ok: 'Fine', warn: 'Careful', bad: 'Problem', q: 'Not known' };
  const line = function (r, big) {
    return r ? '<div class="chk ' + r[0] + (big ? ' big' : '') + '"><svg viewBox="0 0 20 20" role="img" aria-label="' + WORD[r[0]] + '">' + ICONS[r[0]] + '</svg><div><b>' + esc(r[1]) + '</b>' + (r[2] ? '<span>' + esc(r[2]) + '</span>' : '') + '</div></div>' : '';
  };
  const btn = function (a, text, more) { return '<button class="btn' + (more && more.main ? ' main' : '') + '" data-a="' + a + '"' + (more && more.id !== undefined ? ' data-id="' + esc(more.id) + '"' : '') + (more && more.on !== undefined ? ' aria-pressed="' + !!more.on + '"' : '') + (more && more.off ? ' disabled' : '') + '>' + esc(text) + '</button>'; };
  const opts = function (list, now) { return list.map(function (o) { const v = Array.isArray(o) ? o : [o, o]; return '<option value="' + esc(v[0]) + '"' + (String(v[0]) === String(now) ? ' selected' : '') + '>' + esc(v[1]) + '</option>'; }).join(''); };

  // -> [colour, one word, sentence]
  function where(p, sit) {
    if (!p) return ['', 'Waiting', 'Not checked yet'];
    if (p.k === 'bad') return ['', 'Error', 'Torn has no player with this ID'];
    const now = Date.now(), mine = threat(p, sit.to);
    let r;
    if (p.k === 'here') r = [mine ? awake(p) ? 'bad' : 'warn' : '', mine ? 'Here' : 'Abroad', 'In ' + (the(p.c) || 'another country')];
    else if (p.k === 'out') {
      const w = win(p);
      r = [mine ? 'warn' : '', mine ? 'Coming' : 'Flying', 'Flying to ' + (the(p.c) || 'another country')];
      if (w) r[2] += w.from > now ? ', lands about ' + tct(w.from) + ' to ' + tct(w.to) : w.to > now ? ', could land any time up to ' + tct(w.to) : ', due to land';
    } else if (p.k === 'hosp') r = [mine ? 'warn' : '', 'Hospital', (p.c ? 'In hospital in ' + the(p.c) : 'In hospital in Torn') + (p.u > now ? ' until ' + tct(p.u) : '')];
    else if (p.k === 'back') r = ['', 'Leaving', 'Flying back to Torn' + (p.c ? ' from ' + the(p.c) : '')];
    else if (p.k === 'home') r = ['', 'Torn', 'In Torn City'];
    else r = ['', 'Away', 'In jail or inactive'];
    if (p.a) r[2] += ', ' + (p.a === 'Offline' ? 'active ' + ago(p.aa) : p.a.toLowerCase() + ' now');
    return r;
  }
  const groups = function (id, x) { return tagsOf(id, x.c, x.st).map(function (t) { return t.indexOf('Mugged you') === 0 ? 'Mugged you' : t; }).concat(judge(x.st[id], x.c).big ? 'Active' : [], beats(id, x.c, x.f) ? 'Can beat' : []); };
  const oddsTag = function (o) { return o ? '<span class="tag ' + { ok: 'can', warn: 'risk', bad: 'hard', q: 'dim' }[o[0]] + '">' + o[1] + (o[2] ? ' FF ' + o[2].toFixed(2) : '') + '</span>' : ''; };
  const aged = function (o) { return Date.now() - o[4] > 30 * DAY ? ', estimated ' + ago(o[4]) : ''; };
  // Opens Torn's attack page. You still press every button there.
  const hit = function (id) { return '<a class="btn main" target="_blank" rel="noopener" href="https://www.torn.com/page.php?sid=attack&amp;user2ID=' + encodeURIComponent(id) + '">Attack</a>'; };
  function tagHtml(id, x, hide) {
    return oddsTag(odds(id, x.c, x.f)) + tagsOf(id, x.c, x.st).filter(function (t) { return !hide || hide.indexOf(t) < 0; }).map(function (t) { return '<span class="tag' + (/^Mugged you|^Overseas/.test(t) ? ' hot' : t === 'Quiet' || t === 'Mug protection' ? ' dim' : '') + '">' + esc(t) + '</span>'; }).join('');
  }
  let openId = '', filter = 'All', sort = 'near', find = '', shown = 40, aims = 10, tab = 'trip', dash = null, pressed = 0;
  function person(id, x, full) {
    const it = x.c.list[id] || {}, p = x.s.ppl[id], e = x.st[id], w = where(p, x.sit), on = full && openId === id;
    const o = sort === 'ff' && full ? odds(id, x.c, x.f) : null;
    const fig = o ? [o[2] ? o[2].toFixed(2) : '?', 'fair fight'] : !e || e.m30 == null ? '' : sort === 'en' && full ? [num(e.en), 'enemies'] : sort === 'a30' && full ? [num(e.a30), 'fights won'] : sort === 'trip' && full ? [num((e.t && e.t[x.sit.to]) || 0), 'trips'] : [money(e.m30), 'in 30 days'];
    return '<div class="p"><button class="prow" data-a="row" data-id="' + id + '" aria-expanded="' + !!on + '"><span class="st ' + w[0] + '">' + w[1] + '</span><span class="who"><b>' + esc(it.n || 'Player ' + id) + '</b>' + tagHtml(id, x) +
      '<small>' + esc(w[2]) + '</small></span><span class="fig">' + (fig ? '<b>' + fig[0] + '</b><small>' + fig[1] + '</small>' : '') + '</span></button>' + (on ? detail(id, x) : '') + '</div>';
  }
  // Someone you can beat, with a button to go and do it.
  function target(id, x, go) {
    const e = x.st[id] || {}, o = odds(id, x.c, x.f), w = where(x.s.ppl[id], x.sit);
    const text = [go === undefined ? w[2] : !x.s.ppl[id].a ? '' : 'Active ' + (x.s.ppl[id].a === 'Offline' ? ago(x.s.ppl[id].aa) : 'now'), 'About ' + o[3] + ' stats' + aged(o), e.m30 ? 'Mugged ' + money(e.m30) + ' in 30 days' : '', e.cs ? 'Works at a 7-star clothing store, so a mug takes 75% less' : ''].filter(Boolean).join('. ') + '.';
    return '<div class="p' + (go ? ' go' : '') + '"><button class="prow one" data-a="row" data-id="' + id + '"><span class="who"><b>' + esc((x.c.list[id] || {}).n || 'Player ' + id) + '</b>' + tagHtml(id, x, ['Overseas', 'Many enemies', 'Quiet', 'Mug protection']) + '<small>' + esc(text) + '</small></span></button>' + (go ? hit(id) : '') + '</div>';
  }
  function tagger(id, x) {
    const it = x.c.list[id];
    return '<div class="acts" role="group" aria-label="Your tags">' + x.c.tags.map(function (t) { return btn('tag', t, { id: id + ':' + t, on: it.t.indexOf(t) >= 0 }); }).join('') + '<input data-c="newtag" data-id="' + id + '" placeholder="New tag" aria-label="New tag" maxlength="24" autocomplete="off" style="width:110px;flex:1 1 90px;max-width:180px"></div>';
  }
  function detail(id, x) {
    const it = x.c.list[id], e = x.st[id], p = x.s.ppl[id], o = odds(id, x.c, x.f), cells = [];
    if (o && o[2]) cells.push([o[2].toFixed(2), 'fair fight, ' + o[1].toLowerCase()], ['~' + o[3], 'battle stats' + aged(o)]);
    if (e && e.m30 != null) {
      cells.push([money(e.m30), 'mugged in 30 days'], [money(e.mt), 'mugged in total'], [num(e.en), 'enemies'], [num(e.a30), 'fights won abroad in 30 days'], [num(e.aa), 'fights won abroad in total']);
      if (it.me) cells.push([it.me[0] + 'x', 'mugged you, last on ' + day(it.me[1])]);
    }
    const trips = e && e.t ? Object.keys(e.t).sort(function (a, b) { return e.t[b] - e.t[a]; }).map(function (k) { return k + ' ' + e.t[k]; }).join(', ') : '';
    const seen = ((p && p.seen) || []).slice(0, 5).map(function (v) { return the(v[0]) + ' on ' + day(v[1]) + ', ' + tct(v[1]) + (v[2] - v[1] > MIN ? ' to ' + tct(v[2]) : ''); }).join('; ');
    return '<div class="more">' + (cells.length ? '<div class="nums">' + cells.map(function (v) { return '<div><b>' + esc(v[0]) + '</b>' + esc(v[1]) + '</div>'; }).join('') + '</div>' : '<p class="note">Their numbers are still being checked.</p>') +
      (trips ? '<p class="note">Trips in the last 30 days: ' + esc(trips) + '.</p>' : '') + (seen ? '<p class="note">You saw them in ' + esc(seen) + '.</p>' : '') +
      '<p class="note">On your list since ' + day(it.d || Date.now()) + (FROM[it.s] ? ': ' + FROM[it.s] : '') + '.' + (p ? ' Checked ' + ago(p.at) + '.' : '') + '</p>' +
      tagger(id, x) + '<label>Your note<input data-c="note" data-id="' + id + '" value="' + esc(it.note || '') + '" maxlength="200" autocomplete="off"></label>' +
      '<div class="acts">' + (canHit(x.sit) && beside(p, spot(x.sit)) ? hit(id) : '') + '<a class="btn" href="/profiles.php?XID=' + encodeURIComponent(id) + '">Open profile</a>' + btn('del', 'Remove', { id: id }) + '</div></div>';
  }

  // Everything a view needs, worked out once per redraw.
  function look() {
    const c = getCfg(), s = getState(), st = getStats(), sit = situation(c, s), d = danger(c, s, sit), t = plan(c, s, sit), bag = bagCheck(c, s, sit);
    return { c: c, s: s, st: st, f: c.ff ? getScores() : null, sit: sit, d: d, t: t, bag: bag, v: verdict(c, s, sit, d), near: d.here.concat(d.out, d.hosp) };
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

  const resume = function (c) { return !c.on && myKey() ? '<div class="acts">' + btn('toggle', 'Resume checking') + '</div>' : ''; };
  /* ---------- the parts that update by themselves ---------- */
  const PART = {
    panel: function () {
      const x = cur, me = x.sit.me;
      if (x.sit.phase === 'abroad') { // one thin line, so it never pushes the shop around
        const hid = me.k === 'hosp', d = x.d, who = x.v[0] === 'q' || !d.n || !x.c.on ? x.v[1] : d.here.length ? some(d.here.length, 'mugger') + ' here, ' + (!d.up ? 'offline' : d.up < d.here.length ? d.up + ' active' : d.up > 1 ? 'all active' : 'active') : d.out.length ? some(d.out.length, 'mugger') + ' flying in' : d.hosp.length ? some(d.hosp.length, 'mugger') + ' in hospital here' : 'List clear until ' + tct(d.clear);
        const text = hid ? 'Hospital until ' + tct(me.u) + '. ' + who : who + (me.wal > RICH && innerWidth > 480 ? '. You carry ' + (me.wal >= 1e7 && me.wal < 1e9 ? '$' + Math.round(me.wal / 1e6) + 'm' : money(me.wal)) : '');
        const prey = hid ? 0 : d.here.filter(function (id) { return beats(id, x.c, x.f) && beside(x.s.ppl[id], x.sit.to); }).length;
        return '<button class="mini ' + x.v[0] + '" data-a="open"' + (prey ? ' data-id="mug"' : '') + '><span>' + esc(text) + '</span><i>' + (prey ? 'Can beat ' + prey : 'Details') + '</i></button>';
      }
      const pick = x.sit.phase === 'home' ? '<label>Mugger Watch for a trip to<select data-c="country">' + opts(LANDS, x.c.country) + '</select></label>' : '<b>Mugger Watch</b>';
      const twice = PAGE.__muggerWatch === true ? '<p class="note">Version 1.0 is still installed. Delete it, so the two don\u2019t share your API calls.</p>' : '';
      return '<div class="card">' + twice + '<div class="top">' + pick + btn('open', 'Dashboard', { main: 1 }) + '</div>' + line(x.v, 1) + resume(x.c) +
        (x.sit.phase === 'back' ? '' : line(cashCheck(x.c, x.s, x.sit, x.t)) + line(x.bag.row)) + phoneNote(x) +
        (x.sit.phase !== 'back' && x.near.length ? '<div class="people">' + x.near.slice(0, 5).map(function (id) { return person(id, x); }).join('') + '</div>' : '') + (x.sit.phase !== 'back' && x.near.length > 5 ? btn('open', 'See all ' + x.near.length) : '') + '</div>';
    },
    state: function () {
      const x = cur, q = getQueue();
      if (x.s.err) return '<span style="color:var(--bad)">' + esc(x.s.err) + '</span>';
      return esc(some(x.d.n, 'mugger') + ' on your list' + (q.items.length ? ', ' + num(q.items.length) + ' left to look up' : ''));
    },
    msg: function () { return msg ? '<p class="msg">' + esc(msg) + '</p>' : ''; },
    form: function () {
      const x = cur, t = x.t, home = x.sit.phase === 'home' || x.sit.phase === 'back';
      const items = [[0, t.shop.length ? 'Choose an item' : 'Prices not loaded yet']].concat(t.shop.map(function (i) { return [i[0], i[1]]; }));
      return '<h2>Your trip</h2><div class="form"><label>Country' + (home ? '<select data-c="country">' + opts(LANDS, x.c.country) + '</select>' : '<select disabled>' + opts([x.sit.to], x.sit.to) + '</select>') + '</label><label>What you buy<select data-c="item">' + opts(items, t.it ? t.it[0] : 0) + '</select></label>' +
        '<label>How many<input type="number" inputmode="numeric" min="1" max="999" data-c="qty" value="' + t.qty + '"></label><label>Price each<input type="number" inputmode="numeric" min="0" data-c="price" value="' + (t.price || '') + '" placeholder="Type the price"></label></div>' +
        '<p class="note">' + (t.own ? 'You typed this price. Clear it to use Torn\u2019s price.' : t.it ? 'The price comes from Torn\u2019s API and can move a little.' : '') + (x.sit.me.cap ? ' You can carry ' + x.sit.me.cap + ' items.' : '') + '</p>';
    },
    checks: function () {
      const x = cur, on = x.sit.phase === 'out' || x.sit.phase === 'abroad';
      return line(x.v, 1) + resume(x.c) + line(cashCheck(x.c, x.s, x.sit, x.t)) + line(x.bag.row) + line(coolCheck(x.s, x.sit)) + phoneNote(x) + (x.s.mute && on ? '<div class="src"><span class="note">Mugger alerts are muted until you\u2019re back in Torn.</span>' + btn('unmute', 'Unmute') + '</div>' : '');
    },
    near: function () {
      const x = cur;
      return x.near.length ? '<h2>In ' + esc(the(x.sit.to)) + ' or on the way</h2><div class="people">' + x.near.map(function (id) { return person(id, x); }).join('') + '</div>' : '';
    },
    steps: function () {
      const x = cur, b = x.bag, w = esc(x.t.it ? x.t.what : 'your item');
      const li = function (t, more) { return '<li><span><b>' + t + '</b> ' + more + '</span></li>'; }, there = x.sit.phase === 'abroad', to = esc(the(x.sit.to));
      const leave = b.out ? li('Just before the restock, use your ' + esc(nice(b.out)) + '.', 'It gets you out, so you can buy and fly home. You can\u2019t do either while you\u2019re in hospital.') : '';
      if (there && x.sit.me.k === 'hosp') return '<h2>While you\u2019re in hospital in ' + to + '</h2><ol>' + leave + li('Out before you\u2019re ready?', b.hide ? 'Use your ' + esc(nice(b.hide)) + ' to go back in, or fly home.' : 'You have no wrong bag left, so fly home at once.') + '</ol>';
      return '<h2>' + (there ? 'While you\u2019re in ' : 'When you land in ') + to + '</h2><ol>' + (there ? '' : li('Have Torn open when you land.', 'Nobody can attack you for the first 15 seconds.')) +
        li('If ' + w + ' is in stock, buy and fly home.', 'Don\u2019t wait around with cash.') +
        (b.hide ? li('Sold out? Use your ' + esc(nice(b.hide)) + ' at once.', 'You go to hospital for 60 to 90 minutes, and nobody can attack you there.') : li('Sold out? You have no bag to self-hosp with.', 'Fly home, or wait at your own risk.')) +
        (leave || (x.sit.phase === 'home' ? li('Pack a bag to get out as well.', 'You need it just before the restock. You can\u2019t buy or fly while you\u2019re in hospital.') : '')) +
        (there ? li('Worried about strangers?', x.c.auto ? 'Open the people list there. Mugger Watch looks them up by itself.' : 'Open the people list there and tap Check.') : '') + '</ol>';
    },
    ffset: function () {
      const x = cur, c = x.c, f = x.f, bad = f && f.err ? '<p class="msg">' + esc(f.err) + '</p>' : '';
      if (c.ff && !f.stop) {
        if (tab === 'mug') return bad ? bad + '<div class="acts">' + btn('ffagain', 'Try again') + '</div>' : '';
        return '<h2>FFScouter</h2><p class="note">Connected with ' + (c.ffKey ? 'its own key' : 'your Torn key') + '. The Targets tab shows who you can beat.</p>' + bad + '<div class="acts">' + (bad ? btn('ffagain', 'Try again') : '') + btn('ffoff', 'Disconnect') + '</div>';
      }
      return '<h2>' + (tab === 'mug' ? 'See who you can beat' : 'FFScouter') + '</h2><p class="note">FFScouter compares your battle stats with theirs. Connect it, and every mugger on your list shows whether you can beat them.</p>' + bad +
        '<label>FFScouter key<span class="pair"><input type="password" data-i="ffkey" autocomplete="off" placeholder="16 letters and numbers">' + btn('ffgo', 'Connect', { main: 1 }) + '</span></label>' + (myKey() ? '<div class="acts">' + btn('ffsame', 'Use my Torn key') + '</div>' : '') +
        '<p class="note">Only a key you signed up with on ffscouter.com works. The one in your FF Scouter script is fine.</p><p class="note">ffscouter.com gets that key and the player IDs on your list. By connecting, you accept its current <a href="https://ffscouter.com/#data-policy" target="_blank" rel="noopener">data policy</a>.</p>';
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
      return slow('prey', [c.ffMax, aims, land, go].join('|'), 4000, function () {
        const now = Date.now(), list = Object.keys(c.list), p = function (id) { return x.s.ppl[id]; }, young = function (id, m) { return !!p(id) && now - p(id).at < m * MIN; };
        const worth = function (id) { const e = x.st[id] || {}; return (e.m30 || 0) * (e.cs ? 0.25 : 1); };
        const all = list.filter(function (id) { return beats(id, c, f); }).sort(function (a, b) { return worth(b) - worth(a); });
        const ids = all.filter(function (id) { return beside(p(id), land) && young(id, 15); }), soon = all.filter(function (id) { return coming(p(id), land) && young(id, 30); }).slice(0, 8);
        const wait = c.on ? all.filter(function (id) { return !p(id) || (p(id).k !== 'bad' && !young(id, 15)); }).length : 0, blank = list.filter(function (id) { return !f.p[id]; }).length;
        const note = !list.length ? 'Your mugger list is empty. Open Find to fill it.' : !all.length ? (blank === list.length ? 'Waiting for scores from FFScouter.' : list.length > 2 && !list.some(function (id) { return f.p[id] && f.p[id][0]; }) ? 'FFScouter has no scores for you yet. After a new sign-up that can take 5 minutes.' : 'Nobody on your list has a score of ' + c.ffMax + ' or lower.') :
          ids.length ? 'Muggers you can beat. The ones who mug the most come first.' : 'You can beat ' + some(all.length, 'mugger') + ' on your list, but nobody is there to attack right now.';
        return '<h2>' + (ids.length ? some(ids.length, 'target') + ' in ' + town + ' now' : 'No targets in ' + town + ' now') + '</h2><p class="note">' + note + (wait ? ' Still checking where ' + num(wait) + (wait === 1 ? ' is.' : ' are.') : '') + '</p>' +
          (ids.length ? '<div class="people">' + ids.slice(0, aims).map(function (id) { return target(id, x, !!go); }).join('') + '</div>' + (ids.length > aims ? btn('aims', 'Show ' + Math.min(10, ids.length - aims) + ' more of ' + num(ids.length)) : '') : '') +
          (soon.length ? '<h2>Coming up in ' + town + '</h2><div class="people">' + soon.map(function (id) { return target(id, x); }).join('') + '</div>' : '');
      });
    },
    score: function () {
      const x = cur, c = x.c, f = x.f, n = { ok: 0, warn: 0, bad: 0, q: 0 };
      if (!f || f.stop) return '';
      let at = 0;
      Object.keys(c.list).forEach(function (id) { const o = odds(id, c, f); if (o) { n[o[0]]++; at = Math.max(at, f.p[id][3]); } });
      const cell = function (v, t) { return '<div><b>' + num(v) + '</b>' + t + '</div>'; };
      return '<h2>What you can beat</h2><div class="nums" style="grid-template-columns:repeat(4,minmax(0,1fr))">' + cell(n.ok, 'can beat') + cell(n.warn, 'risky') + cell(n.bad, 'too strong') + cell(n.q, 'no estimate') + '</div>' +
        '<label class="rule"><span>Can beat, up to a fair fight score of</span><input type="number" inputmode="decimal" min="1" max="10" step="0.1" data-c="ffMax" value="' + c.ffMax + '"><span></span></label>' +
        '<p class="note">A score of 3 means they have about half your battle stats. 3.7 means about the same. Lower the limit if you lose fights.</p>' +
        '<p class="note">Scores come from <a href="https://ffscouter.com" target="_blank" rel="noopener">FFScouter</a>' + (at ? ', last checked at ' + tct(Math.min(at, Date.now())) + ' TCT' : '') + '. They are estimates from battle stats only, so weapons, armor, drugs and perks don\u2019t count. Torn doesn\u2019t show how much cash someone carries.</p>';
    },
    lands: function () {
      const x = cur;
      return slow('lands', x.sit.to, 4000, function () {
        const m = {};
        LANDS.forEach(function (l) { m[l] = { here: 0, out: 0, hosp: 0, t: 0 }; });
        Object.keys(x.c.list).forEach(function (id) {
          const p = x.s.ppl[id], e = x.st[id];
          if (p && p.c && m[p.c] && m[p.c][p.k] !== undefined) m[p.c][p.k]++;
          if (e && e.t) Object.keys(e.t).forEach(function (l) { m[l].t += e.t[l]; });
        });
        const top = Math.max.apply(null, LANDS.map(function (l) { return m[l].t; }).concat(1)), none = { Canada: 1, Mexico: 1, Hawaii: 1 };
        const order = LANDS.slice().sort(function (a, b) { return m[b].t - m[a].t || m[b].here - m[a].here; });
        return '<h2>Where your muggers go</h2><table><thead><tr><th>Country</th><th>There<br>now</th><th>Flying<br>in</th><th style="width:34%">Trips in<br>30 days</th></tr></thead><tbody>' + order.map(function (l) {
          const v = m[l], here = v.here + v.hosp;
          return '<tr' + (l === x.sit.to ? ' class="on"' : '') + '><td><button class="btn" data-a="land" data-id="' + l + '">' + l + '</button></td><td' + (here ? ' class="bad"' : '') + '>' + here + '</td><td' + (v.out ? ' class="warn"' : '') + '>' + v.out + '</td><td>' + (none[l] ? '<span class="note">Not counted</span>' : num(v.t) + '<span class="meter">' + (v.t ? '<i style="width:' + (100 * v.t / top).toFixed(1) + '%"></i>' : '') + '</span>') + '</td></tr>';
        }).join('') + '</tbody></table><p class="note">Counts only the ' + some(x.d.n, 'player') + ' on your list. Tap a country to plan a trip there.</p>';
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
          near: function (id) { const p = x.s.ppl[id], k = threat(p, x.sit.to) ? { here: 0, out: 1, hosp: 2 }[p.k] : 3; return -(k * 1e14 + (k < 3 ? 0 : Math.min(soonest(p, x.sit.to) || 9e13, 9e13))); },
          m30: function (id) { return (x.st[id] || {}).m30 || 0; }, en: function (id) { return (x.st[id] || {}).en || 0; }, a30: function (id) { return (x.st[id] || {}).a30 || 0; },
          trip: function (id) { const e = x.st[id]; return (e && e.t && e.t[x.sit.to]) || 0; },
          ff: function (id) { const o = odds(id, x.c, x.f); return o && o[2] ? -o[2] : -99; },
        }[sort];
        let ids = Object.keys(x.c.list).filter(function (id) {
          if (words && id !== words && String(x.c.list[id].n).toLowerCase().indexOf(words) < 0 && String(x.c.list[id].note || '').toLowerCase().indexOf(words) < 0) return false;
          return filter === 'All' || groups(id, x).indexOf(filter) >= 0;
        });
        if (!ids.length) return '<p class="note">' + (x.d.n ? 'No one matches.' : 'Your list is empty. Open Find to fill it.') + '</p>';
        ids = ids.map(function (id) { return [id, val(id)]; }).sort(function (a, b) { return b[1] - a[1] || (x.c.list[a[0]].n < x.c.list[b[0]].n ? -1 : 1); }).map(function (v) { return v[0]; });
        return '<div class="people">' + ids.slice(0, shown).map(function (id) { return person(id, x, true); }).join('') + '</div>' + (ids.length > shown ? btn('more', 'Show ' + Math.min(40, ids.length - shown) + ' more of ' + num(ids.length)) : '');
      });
    },
    progress: function () {
      const q = getQueue(), c = cur.c, left = q.items.length;
      if (!q.total) return '';
      if (q.bad >= 3) return '<h2>Stopped</h2><p class="note">Torn refused to share mug history (code ' + q.code + '). Screenshot this and send it to Claude.</p>';
      if (!left) return '<h2>Done</h2><p class="note">Looked up ' + some(q.total, 'player') + '. ' + (q.added || q.skipped ? num(q.added) + ' added, ' + num(q.skipped) + ' not mugging enough right now.' : 'All of them were already on your list.') + '</p>';
      const mins = Math.max(1, Math.round(left * 2.4 / c.perMin));
      return '<div class="head"><h2>Looking up ' + num(q.done + 1) + ' of ' + num(q.total) + '</h2>' + btn('stop', 'Stop') + '</div><span class="meter" style="margin:0"><i style="width:' + (100 * q.done / q.total).toFixed(1) + '%"></i></span><p class="note">' + (c.on ? 'About ' + mins + ' min left. It keeps going on any Torn page.' : 'Checking is paused. Resume it in Settings.') + ' ' + num(q.added) + ' added so far.</p>';
    },
    rules: function () {
      const c = cur.c, box = function (k, label, unit) { return '<label class="rule"><span>' + label + '</span><input type="number" inputmode="numeric" min="0" data-c="' + k + '" value="' + c[k] + '"><span>' + unit + '</span></label>'; };
      return '<h2>Who counts as a mugger</h2>' + box('big', 'Mugged in 30 days', '$ million') + box('en', 'Enemies', 'or more') + box('ab', 'Fights won abroad in 30 days', 'or more') +
        '<p class="note">A player is added when they reach the first number. They are also added when they mugged $10 million in 30 days and reach the second or third.</p>' +
        '<p class="note">Enemies alone are not enough. In early 2026 about 870 players had 100 or more, and only 1 in 3 of them mugged $70m or more in 3 months. Half of the 250 biggest muggers had fewer than 100.</p>';
    },
    power: function () { const c = cur.c; return '<div class="acts">' + btn('toggle', c.on ? 'Pause checking' : 'Resume checking') + '</div>'; },
    scan: function () {
      const x = cur, ids = pageIds(), wait = {}, tried = autoScan(x.sit) ? asked : {}, early = onPeople() && !x.s.me && x.c.on && !!myKey(), full = Object.keys(asked).length >= ROUND; // early: your own status comes first
      getQueue().items.forEach(function (i) { wait[i[0]] = 1; });
      const todo = ids.filter(function (id) { return !knows(x.st[id]); }), left = todo.filter(function (id) { return wait[id]; }).length, tap = todo.filter(function (id) { return !early && !wait[id] && (!autoScan(x.sit) || tried[id] || full); });
      const hits = ids.filter(function (id) { return x.c.list[id] || (knows(x.st[id]) && judge(x.st[id], x.c).hit); });
      mark(hits);
      const title = hits.length ? some(hits.length, 'mugger') + ' on this page' : left || early ? 'Looking for muggers\u2026' : todo.length ? 'Any muggers here?' : 'No muggers on this page';
      const note = left ? 'Looking up ' + some(left, 'stranger') + '. Muggers get added to your list.' : tap.length ? (hits.length ? '' : 'Looks up mug history and enemies. Muggers are added to your list.') : todo.length ? '' : 'Everyone on this page has been looked up.';
      return '<div class="card"><div class="head"><b>' + title + '</b>' + (left || !tap.length ? '' : btn('scan', 'Check ' + some(tap.length, 'player'), { main: 1 })) + '</div>' + (note ? '<p class="note">' + note + '</p>' : '') +
        (hits.length ? '<div class="people">' + hits.map(function (id) { return x.c.list[id] ? person(id, x) : '<div class="p"><p class="note" style="padding:10px 0">' + esc(x.st[id].n) + ' was removed from your list by you</p></div>'; }).join('') + '</div>' : '') + '</div>';
    },
    prof: function () {
      const x = cur, id = profId(), it = x.c.list[id], e = x.st[id], j = judge(e, x.c), o = odds(id, x.c, x.f);
      let title = 'Is this player a mugger?', text = 'Looks up their mug history and enemies.';
      if (looking === id) { title = 'Checking\u2026'; text = ''; }
      else if (e && e.m30 != null) {
        title = j.hit ? 'Active mugger' : e.m30 >= SMALL ? 'Mugs a little' : 'Not mugging right now';
        const t = e.t && e.t[x.c.country];
        text = 'Mugged ' + money(e.m30) + ' in 30 days and ' + money(e.mt) + ' in total. ' + some(e.en, 'enemy', 'enemies') + '. Won ' + some(e.a30, 'fight') + ' abroad in 30 days' + (t ? ', with ' + some(t, 'trip') + ' to ' + the(x.c.country) : '') + '.';
      }
      return '<div class="card"><div class="head"><b>' + esc(title) + '</b><div class="acts">' + (looking === id ? '' : btn('look', e ? 'Check again' : 'Check', { main: !e })) + (it ? btn('del', 'Stop tracking', { id: id }) : btn('track', 'Track', { id: id })) + '</div></div>' + (text ? '<p class="note">' + esc(text) + '</p>' : '') +
        (o ? '<p class="note">' + esc(o[2] ? { ok: 'You can beat them', warn: 'Risky for you', bad: 'Too strong for you' }[o[0]] + ': fair fight ' + o[2].toFixed(2) + ', about ' + o[3] + ' stats' + aged(o) + '.' : 'FFScouter has no estimate for them.') + (e && e.cs ? ' They work at a 7-star clothing store, so a mug takes 75% less.' : '') + '</p>' : '') +
        (it ? '<div>' + tagHtml(id, x, it.t) + '</div>' + tagger(id, x) : '') + '</div>';
    },
  };

  /* ---------- the dashboard ---------- */
  const TABS = {
    trip: function () { return '<div class="cols"><div class="col"><section class="card" data-r="checks"></section><section class="card" data-r="near"></section><section class="card" data-r="form"></section></div><div class="col"><section class="card" data-r="steps"></section><section class="card" data-r="lands"></section></div></div>'; },
    mug: function () { return '<div class="cols"><div class="col"><section class="card" data-r="ffset"></section><section class="card" data-r="ready"></section><section class="card" data-r="prey"></section></div><div class="col"><section class="card" data-r="score"></section></div></div>'; },
    list: function () {
      return '<section class="card"><div class="form"><label>Search<input type="search" data-i="find" value="' + esc(find) + '" placeholder="Name or ID" autocomplete="off"></label><label>Sort by<select data-i="sort">' + opts([['near', 'Closest danger'], ['m30', 'Mugged in 30 days'], ['en', 'Enemies'], ['a30', 'Fights won abroad'], ['trip', 'Trips to your country']].concat(getCfg().ff ? [['ff', 'Easiest to beat']] : []), sort) + '</select></label></div><div class="chips" data-r="chips"></div><div data-r="list"></div></section>';
    },
    find: function () {
      const src = function (title, note, action) { return '<div class="src"><div><b>' + title + '</b><span class="note">' + note + '</span></div>' + action + '</div>'; };
      return '<section class="card" data-r="progress"></section><div class="cols"><section class="card"><h2>Fill your list</h2>' +
        src('Everyone who mugged you', 'From your attack log. Always added.', btn('mine', 'Import')) +
        src('The 250 biggest muggers of early 2026', 'From Glasnost\u2019s public ranking. Only the ones still mugging are added. About ' + Math.round(600 / getCfg().perMin) + ' minutes.', btn('top', 'Check')) +
        src('Your Torn enemies list', 'Only the ones who mug are added.', btn('enemies', 'Check')) +
        '<div class="src wide"><label>Player IDs, profile links or a copied forum list<textarea data-i="ids" placeholder="1234567, 2345678"></textarea></label>' + btn('ids', 'Add players') + '</div>' +
        '<div class="src wide"><label>A whole faction<span class="pair"><input data-i="fac" placeholder="Faction ID or link" autocomplete="off">' + btn('fac', 'Check') + '</span></label></div>' +
        '<p class="note">The people list abroad is checked by itself. On a profile, a faction page or in player search, tap Check.</p></section><section class="card" data-r="rules"></section></div>';
    },
    set: function () {
      const c = getCfg(), tick = function (k, text) { return '<label class="tick"><input type="checkbox" data-c="' + k + '"' + (c[k] ? ' checked' : '') + '>' + text + '</label>'; }, own = c.ff && c.ffKey;
      return '<div class="cols"><div class="col"><section class="card"><h2>API key</h2><p class="note">' + (myKey() ? 'A key is set. Paste a new one only to replace it.' : 'Make a Limited key in Torn under Settings, API Keys, then paste it here.') + '</p><span class="pair"><input type="password" data-i="key" autocomplete="off" aria-label="API key" placeholder="16 letters and numbers">' + btn('key', 'Save') + '</span></section>' +
        '<section class="card" data-r="ffset"></section>' +
        '<section class="card"><h2>Alerts</h2>' + tick('al', 'Tell me about active muggers on a trip') + '<p class="note">Once shortly before you land. After that only when someone new is active there while you carry more than $2 million, at most every 10 minutes.</p>' + (c.ff ? tick('soft', 'Leave out the ones I can beat') : '') + tick('sound', 'Sound and vibration') +
        (app() ? tick('lock', 'Alerts on a locked phone') + '<p class="note">5 minutes before you land, and before your hospital time abroad ends, your phone reminds you to open Torn. After take-off, or after going into hospital, keep Torn open for a few seconds until you see \u201cPhone alert set\u201d. ' + (c.lock ? '' : 'While this is off, alerts only work with Torn open. ') + 'New muggers are only found while Torn is open.</p>' : '<p class="note">You also get told when your hospital time abroad is about to end. On a PC, alerts only work while Torn is open.</p>') + (window.Notification && !window.flutter_inappwebview ? '<div class="acts">' + btn('notif', 'Allow PC notifications') + '</div>' : '') + '</section></div>' +
        '<div class="col"><section class="card"><h2>Checking</h2><div data-r="power"></div>' + tick('auto', 'Look up strangers on the people list abroad') + '<div class="form"><label>Calls a minute<input type="number" inputmode="numeric" min="5" max="80" data-c="perMin" value="' + c.perMin + '"></label><label>Spare cash, %<input type="number" inputmode="numeric" min="0" max="50" data-c="spare" value="' + c.spare + '"></label></div><p class="note">Torn allows 100 calls a minute across all your scripts together. Checking runs only while Torn is open on this device.</p></section>' +
        '<section class="card"><h2>Phone and PC</h2><p class="note">Each device keeps its own list. Copy a backup on one and restore it on the other. Your keys are not in it.</p><div class="acts">' + btn('copy', 'Copy backup') + '</div><label>Restore a backup<textarea data-i="back" placeholder="Paste the backup here"></textarea></label><div class="acts">' + btn('back', 'Restore') + '</div></section>' +
        '<section class="card"><h2>Your data</h2><table class="tos"><tbody><tr><td>Data storage</td><td>Only on this device' + (c.ff ? '. FFScouter keeps its own records, listed in its data policy' : '') + '</td></tr><tr><td>Data sharing</td><td>' + (c.ff ? 'FFScouter gets the player IDs on your list. Nobody else gets anything' : 'Nobody') + '</td></tr><tr><td>Purpose of use</td><td>Your own trips and fights</td></tr>' +
        '<tr><td>Key storage and sharing</td><td>Only on this device. Your Torn key is sent only to api.torn.com' + (c.ff && !own ? ' and ffscouter.com' : '') + (own ? '. Your FFScouter key is sent only to ffscouter.com' : '') + '</td></tr><tr><td>Key access level</td><td>Limited. A Public key works without cash, blood bags and your attack log</td></tr></tbody></table><p class="note">Mugger Watch ' + V + '</p></section></div></div>';
    },
  };
  function setTab(t) {
    tab = t;
    if (!dash) return;
    Array.prototype.forEach.call(dash.b.querySelectorAll('[role=tab]'), function (n) { n.setAttribute('aria-selected', String(n.getAttribute('data-id') === t)); });
    dash.b.querySelector('main').innerHTML = '<div data-r="msg" role="status"></div>' + TABS[t]();
    dash.b.firstChild.scrollTop = 0;
    draw(true);
  }
  function openDash(t) {
    if (dash) { if (t) setTab(t); return; }
    dash = hosts.dash = host('dash');
    dash.b.innerHTML = '<div class="dash" role="dialog" aria-modal="true" aria-label="Mugger Watch"><header><div><h1>Mugger Watch</h1><p class="note" data-r="state"></p></div>' + btn('close', 'Close') + '</header><nav class="tabs"><div role="tablist">' +
      [['trip', 'Trip'], ['mug', 'Targets'], ['list', 'Muggers'], ['find', 'Find'], ['set', 'Settings']].map(function (v) { return '<button role="tab" aria-selected="false" data-a="tab" data-id="' + v[0] + '">' + v[1] + '</button>'; }).join('') + '</div></nav><main></main></div>';
    document.body.appendChild(dash.h);
    dash.lock = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    msg = '';
    const c = getCfg();
    setTab(t || (!myKey() || !c.on ? 'set' : !Object.keys(c.list).length ? 'find' : tab === 'set' || tab === 'find' ? 'trip' : tab));
    dash.b.querySelector('[data-a=close]').focus({ preventScroll: true });
  }
  function closeDash() {
    if (!dash) return;
    document.documentElement.style.overflow = dash.lock || '';
    dash.h.remove();
    delete hosts.dash;
    dash = null;
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && dash) closeDash(); });

  /* ---------- drawing ---------- */
  const hosts = {};
  function host(name) { // its own shadow root, so Torn's styles and ours never mix
    const h = document.createElement('div'), r = h.attachShadow({ mode: 'open' }), st = document.createElement('style'), b = document.createElement('div');
    h.className = 'mugw2 mugw2-' + name; st.textContent = CSS; b.className = 'mw';
    r.appendChild(st); r.appendChild(b);
    b.addEventListener('pointerdown', function () { pressed = Date.now(); });
    b.addEventListener('click', onClick); b.addEventListener('change', onChange); b.addEventListener('input', onInput);
    b.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); });
    return { h: h, b: b };
  }
  function put(el, html) {
    if (el._h === html) return;
    const now = el.getRootNode().activeElement, inside = now && el.contains(now);
    if (inside && /^(INPUT|SELECT|TEXTAREA)$/.test(now.tagName)) return;
    const a = inside ? now.getAttribute('data-a') : '', id = inside ? now.getAttribute('data-id') : '';
    el._h = html; el.innerHTML = html;
    if (a) { const n = Array.prototype.filter.call(el.querySelectorAll('[data-a]'), function (v) { return v.getAttribute('data-a') === a && v.getAttribute('data-id') === id; })[0]; if (n) n.focus({ preventScroll: true }); }
  }
  function draw(force) {
    if (force !== true && Date.now() - pressed < 700) return; // do not redraw under a finger
    if (force === true) Object.keys(kept).forEach(function (k) { delete kept[k]; });
    banner();
    const on = Object.keys(hosts).filter(function (k) { return hosts[k].h.isConnected; });
    if (!on.length) return;
    cur = look();
    on.forEach(function (k) { Array.prototype.forEach.call(hosts[k].b.querySelectorAll('[data-r]'), function (el) { put(el, PART[el.getAttribute('data-r')]()); }); });
  }
  let ban = null;
  function banner() {
    const s = getState(), text = s.banner;
    if (!text) { if (ban) { ban.h.remove(); ban = null; } return; }
    if (ban && ban.t === text && ban.h.isConnected) return;
    if (ban) ban.h.remove();
    ban = host('ban'); ban.t = text;
    ban.b.innerHTML = '<div class="ban" role="alert"><span>' + esc(text) + '</span>' + (s.rank === 2 ? '<button class="alt" data-a="mute">Mute trip</button>' : '') + '<button data-a="seen">OK</button></div>';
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
  function mark(hits) { links().forEach(function (v) { const w = hits.indexOf(v[0]) >= 0 ? '2px solid #e5575a' : ''; if (v[1].style.outline !== w) v[1].style.outline = w; }); }
  function show(name, root, want) {
    let o = hosts[name];
    if (!want) { if (o && o.h.isConnected) o.h.remove(); return; }
    if (!o) { o = hosts[name] = host(name); o.b.innerHTML = '<div data-r="' + name + '"></div>'; }
    if (o.h.isConnected) return;
    if (name !== 'panel' && hosts.panel && hosts.panel.h.isConnected) hosts.panel.h.insertAdjacentElement('afterend', o.h); else root.insertBefore(o.h, root.firstChild);
  }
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
  function place() {
    const root = pageRoot();
    if (!root) return;
    const sit = situation(getCfg(), getState()), going = sit.phase === 'out' || sit.phase === 'abroad', id = profId();
    show('panel', root, onTravel() || (going && (onHome() || onPeople())));
    if (onPeople()) scanPeople(sit);
    show('scan', root, onLists() && pageIds().length > 0);
    show('prof', root, !!id && Number(id) !== (getState().me || {}).id);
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
    open: function (id) { openDash(id); },
    close: closeDash,
    tab: function (id) { msg = ''; setTab(id); },
    seen: function () { editState(function (s) { s.banner = ''; s.rank = 0; }); },
    mute: function () { editState(function (s) { s.mute = 1; s.banner = ''; s.rank = 0; }); },
    unmute: function () { editState(function (s) { s.mute = 0; }); },
    ffgo: function () {
      const k = field('ffkey').value.trim();
      if (!/^[A-Za-z0-9]{16}$/.test(k)) { msg = 'An FFScouter key is 16 letters and numbers.'; return; }
      connect(k);
    },
    ffsame: function () { connect(''); },
    ffagain: function () { editScores(function (s) { s.err = ''; s.hold = 0; s.stop = 0; s.at = 0; }); scores(); },
    ffoff: function () { editCfg(function (c) { c.ff = false; c.ffKey = ''; c.soft = false; }); save(SCORES, JSON.parse(SCORES0S)); if (sort === 'ff') sort = 'near'; setTab(tab); msg = 'FFScouter is disconnected. Its key and scores are gone from this device.'; },
    aims: function () { aims += 10; },
    toggle: function () { editCfg(function (c) { c.on = !c.on; }); editState(function (s) { s.hold = 0; s.err = ''; }); },
    row: function (id) {
      if (dash && tab === 'list') { openId = openId === id ? '' : id; return; }
      openId = id; filter = 'All'; find = getCfg().list[id].n || id; openDash('list');
    },
    land: function (id) { if (situation(getCfg(), getState()).phase === 'out') return; editCfg(function (c) { c.country = id; }); dash.b.firstChild.scrollTop = 0; },
    filter: function (id) { filter = id; shown = 40; },
    more: function () { shown += 40; },
    del: function (id) { const n = (getCfg().list[id] || {}).n || id; drop(id); if (openId === id) openId = ''; if (dash) msg = n + ' removed. Checks won\u2019t add them again.'; },
    track: function (id) { add([[id, (getStats()[id] || {}).n || '']], 'ids'); if (!getStats()[id]) DO.look(); },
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
    mine: function () { importMine(); },
    enemies: function () { importEnemies(); },
    top: function () { enqueue(TOP.split(','), 'top'); msg = ''; dash.b.firstChild.scrollTop = 0; },
    fac: function () { importFaction(field('fac').value); },
    ids: function () {
      const ids = idsIn(field('ids').value);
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
      setTab('set'); msg = Object.keys(getCfg().list).length ? 'Key saved.' : 'Key saved. Now open Find to fill your list.';
    },
    notif: function () { Notification.requestPermission().then(function (r) { tell(r === 'granted' ? 'Notifications are on.' : 'Your browser is blocking notifications.'); }); },
    copy: function () {
      const c = getCfg(), o = {};
      ['list', 'skip', 'buy', 'country', 'spare', 'big', 'en', 'ab', 'tags', 'ffMax'].forEach(function (k) { o[k] = c[k]; });
      toClipboard('MW2.' + btoa(unescape(encodeURIComponent(JSON.stringify(o))))).then(function () { tell('Backup copied. Open this page on the other device and restore it there.'); }, function () { tell('Your browser blocked copying.'); });
    },
    back: function () {
      let o = null;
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
// ===== END OF MUGGER WATCH 2.2.0 (if you can see this line, the whole script was copied) =====
