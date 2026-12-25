// ==UserScript==
// @name         Torn Account Reader
// @namespace    ts.account-reader
// @version      1.0.0
// @description  Reads your own account with the official Torn API and makes one summary for your dashboard. Read-only. Works in Torn PDA and on PC.
// @match        https://www.torn.com/preferences.php*
// @run-at       document-end
// @grant        none
// @updateURL    https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/account-reader.user.js
// @downloadURL  https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/account-reader.user.js
// ==/UserScript==

// What it does: asks api.torn.com for your own data, adds it up on this device, and lets you copy the result.
// What it never does: click, buy, sell or attack for you, open Torn pages, or send anything anywhere else.
//
// How your key is used
//   Key needed ........ Full Access (only Full Access can read your log)
//   Key stored ........ no, it is forgotten when the page closes
//   Data stored ....... on this device only, for up to 3 days, so you can pause
//   Data shared ....... with nobody; you copy it yourself
//   In the copied text  no key, no player names, no player IDs

(function () {
  'use strict';
  if (window.__tornAccountReader) return;
  window.__tornAccountReader = true;

  const PDA_KEY = '###PDA-APIKEY###'; // Torn PDA fills this in by itself
  const STORE = 'torn-account-reader-v1';
  const GAP = 700; // ms between calls: about 85 a minute, under Torn's limit of 100
  const DAY = 86400, YEARS2 = 730;

  let key = PDA_KEY.indexOf('#') === -1 ? PDA_KEY : '';
  let running = false, stopAsked = false, stepId = '', lastCall = 0, me = 0, packed = '';

  const now = () => Math.floor(Date.now() / 1000);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const shift = ts => new Date(ts * 1000).getTimezoneOffset() * 60; // your clock, summer time included
  const dayOf = ts => Math.floor((ts - shift(ts)) / DAY);
  const slotOf = ts => Math.floor((((ts - shift(ts)) % DAY) + DAY) % DAY / 1800);
  const monthOf = ts => { const d = new Date(ts * 1000); return d.getFullYear() * 100 + d.getMonth() + 1; };
  const errOf = (e, extra) => Object.assign(e, extra);

  // ---------- saved progress, so you can pause or close the app ----------
  const fresh = () => ({ v: 1, made: now(), stage: {}, count: {}, cur: {}, tmp: {}, notes: [], d: {}, samples: {}, titles: {}, who: {}, todo: [] });
  let R = fresh();
  try {
    const old = JSON.parse(localStorage.getItem(STORE));
    if (old && old.v === 1 && now() - old.made < 3 * DAY) R = old;
  } catch (e) { /* start fresh */ }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(R)); } catch (e) { /* carries on in memory */ } };
  const note = (where, e) => { if (R.notes.length < 60) R.notes.push(where + ': ' + (e.code ? 'error ' + e.code + ' ' : '') + e.message); };

  // Other players become numbers: 1, 2, 3...
  const who = id => { if (!id) return 0; if (!R.who[id]) R.who[id] = Object.keys(R.who).length + 1; return R.who[id]; };

  // ---------- Torn API ----------
  const getJson = async url => {
    try { return await (await fetch(url)).json(); }
    catch (e) {
      if (typeof PDA_httpGet === 'function') return JSON.parse((await PDA_httpGet(url)).responseText);
      throw e;
    }
  };
  const api = async (path, params) => {
    const q = new URLSearchParams(Object.assign({}, params, { comment: 'AccountReader', key: key }));
    let last = null;
    for (let tries = 0; tries < 7; tries++) {
      if (stopAsked) throw errOf(new Error('paused'), { stop: true });
      await sleep(Math.max(0, lastCall + GAP - Date.now()));
      lastCall = Date.now();
      let j;
      try { j = await getJson('https://api.torn.com/v2/' + path + '?' + q); if (stepId) R.count[stepId] = (R.count[stepId] || 0) + 1; draw(); }
      catch (e) { last = new Error('no connection'); say('No connection. Trying again...'); await sleep(3000); continue; }
      if (!j.error) return j;
      last = errOf(new Error(j.error.error || 'API error'), { code: j.error.code });
      if (j.error.code === 5) { say('Torn asked for a short break. Waiting 20 seconds...'); await sleep(20000); continue; }
      if ([8, 9, 15, 17, 24].indexOf(j.error.code) !== -1) { await sleep(5000); continue; }
      throw last;
    }
    throw last;
  };

  // ---------- reading log entries ----------
  const val = x => (typeof x === 'number' ? x : typeof x === 'string' && /^-?[\d,]+(\.\d+)?$/.test(x) ? +x.replace(/,/g, '') : 0);
  const pick = (d, keys) => { for (const k of keys) { const v = val(d[k]); if (v) return v; } return 0; };
  const find = (d, re) => { let best = 0; for (const k in d) if (re.test(k) && Math.abs(val(d[k])) > Math.abs(best)) best = val(d[k]); return best; };
  const CASH = ['money', 'money_gained', 'money_mugged', 'balance_change', 'pay', 'cost_total', 'rent', 'upkeep_paid', 'cost', 'amount', 'worth', 'value', 'total'];
  const itemsOf = d => {
    const out = [], map = o => { for (const k in o) if (/^\d+$/.test(k)) out.push([+k, val(o[k]) || 1]); }, src = d.items || d.items_gained;
    if (Array.isArray(src)) src.forEach(i => { if (i) out.push([val(i.id), val(i.qty) || val(i.quantity) || 1]); });
    else if (src && typeof src === 'object') map(src);
    else if (d.item && typeof d.item === 'object') map(d.item);
    else if (val(d.item)) out.push([val(d.item), val(d.quantity) || val(d.qty) || 1]);
    return out.filter(i => i[0] > 0);
  };
  // One example per log type, so the dashboard can be checked. Anything that could be a person or a text is hidden.
  const OPEN = /money|cash|cost|price|value|amount|qty|quantity|total|fee|tax|energy|nerve|happy|point|gain|used|before|after|increas|decreas|duration|area|origin|destination|method|item|worth|pay|percent|balance|stock|share|trains|gym|upkeep|rent|days|action|drug|cooldown|addict/i;
  const clean = (o, open) => {
    if (Array.isArray(o)) return o.slice(0, 2).map(x => clean(x, open));
    if (o && typeof o === 'object') { const c = {}; for (const k in o) c[k] = clean(o[k], open || OPEN.test(k)); return c; }
    return open ? o : '?' + typeof o;
  };
  const sample = l => { R.titles[l.details.id] = l.details.title; if (!R.samples[l.details.id]) R.samples[l.details.id] = clean(l.data || {}, false); };

  const add = (o, k, vals) => { const a = o[k] = o[k] || vals.map(() => 0); vals.forEach((v, i) => { a[i] += v; }); };
  // flights: [take-off, country, method, minutes one way, landed after, left again after, home after, [[item, how many, price each]]]
  const EMPTY = { drugs: {}, uses: {}, mugs: [], flights: [], rehab: [], gym: {}, gyms: {}, payouts: [], bank: [], home: [], bought: {}, sold: {}, trade: {}, museum: [], crime: {}, loot: {}, money: {}, act: {}, risk: {}, sellHour: {}, reach: {} };
  // D.money columns, one row per day
  const COL = ['stockCash', 'pay', 'faction', 'homeOut', 'homeIn', 'travelFees', 'sales', 'fees', 'buys', 'tradeIn', 'tradeOut', 'moneyIn', 'moneyOut', 'crime', 'flipProfit', 'travelSales', 'otherSales', 'pointsIn', 'pointsOut', 'rehab'];
  const led = (D, ts, col, amount) => { const k = dayOf(ts), a = D.money[k] = D.money[k] || COL.map(() => 0); a[COL.indexOf(col)] += Math.round(amount); };
  const act = (D, ts) => { const k = dayOf(ts), s = slotOf(ts), a = D.act[k] = D.act[k] || [0, 0]; a[s % 2] |= 1 << (s >> 1); }; // which half hours you were active
  const perItem = (o, item, ts, vals) => add(o[item] = o[item] || {}, monthOf(ts), vals);
  const unitCost = (D, item, ts) => { // what you usually pay for it around that time
    const b = D.bought[item]; if (!b) return 0;
    let m = b[monthOf(ts)]; if (!m) { m = [0, 0]; for (const k in b) { m[0] += b[k][0]; m[1] += b[k][1]; } }
    return m[0] ? m[1] / m[0] : 0;
  };

  const drug = (l, D) => { (D.drugs[l.details.id] = D.drugs[l.details.id] || []).push(l.timestamp); act(D, l.timestamp); };
  const GYM = { 5300: 'strength', 5301: 'defense', 5302: 'speed', 5303: 'dexterity' };
  const GROUPS = [
    { id: 'drugs', text: 'drugs', ids: [2290, 2291, 2210, 2211, 2280, 2281, 2230, 2231, 2270, 2271], pages: 40, take: drug },
    { id: 'drugs2', text: 'drugs', ids: [2200, 2201, 2220, 2221, 2240, 2241, 2250, 2251, 2260, 2261], pages: 15, take: drug },
    { id: 'uses', text: 'refills, cans and boosters', ids: [4900, 4905, 2390, 2040, 2180, 2190, 2020, 2030], pages: 40, take: (l, D) => { const k = dayOf(l.timestamp); add(D.uses[k] = D.uses[k] || {}, l.details.id, [1, val(l.data.energy_increased)]); act(D, l.timestamp); } },
    { id: 'mugs', text: 'mugs against you', ids: [8156], pages: 10, take: (l, D) => { D.mugs.push([l.timestamp, pick(l.data, ['money_mugged']) || find(l.data, /mug|money|lost/i), who(val(l.data.attacker))]); } },
    { id: 'travel', text: 'flights', ids: [6000, 6003, 4201, 6001, 6002, 6005], pages: 120, take: (l, D) => {
      const d = l.data, id = l.details.id, T = R.tmp.travel = R.tmp.travel || [];
      if (id === 6005) { D.rehab.push([l.timestamp, val(d.cost), val(d.addiction)]); led(D, l.timestamp, 'rehab', val(d.cost)); }
      else if (id === 6001 || id === 6002) led(D, l.timestamp, 'travelFees', pick(d, CASH));
      else if (id === 4201) T.push([l.timestamp, 3, val(d.item), val(d.quantity), val(d.cost_each) || Math.round(val(d.cost_total) / (val(d.quantity) || 1))]);
      else T.push([l.timestamp, id === 6000 ? 1 : 2, val(d.origin), val(d.destination), val(d.duration), String(d.travel_method || '')]);
      if (id !== 6003) act(D, l.timestamp);
    }, done: D => { // turn departures, landings and purchases into flights
      const T = (R.tmp.travel || []).sort((a, b) => a[0] - b[0] || a[1] - b[1]); let f = null;
      const end = () => { if (f) D.flights.push(f); f = null; };
      for (const t of T) {
        const after = f ? Math.round((t[0] - f[0]) / 60) : 0; // minutes since take-off
        if (t[1] === 1 && t[3] !== 1) { end(); f = [t[0], t[3], t[5], Math.round(t[4] / 60), 0, 0, 0, []]; } // left Torn
        else if (t[1] === 1 && f) { f[5] = after; f[6] = after + Math.round(t[4] / 60); } // flying home
        else if (t[1] === 2 && f && t[3] !== 1) f[4] = after; // landed abroad
        else if (t[1] === 2 && f) { f[6] = after; end(); } // home again
        else if (t[1] === 3 && f) f[7].push([t[2], t[3], t[4]]);
      }
      end(); delete R.tmp.travel;
    } },
    { id: 'gym', text: 'gym', ids: [5300, 5301, 5302, 5303], pages: 60, take: (l, D) => {
      const n = Object.keys(GYM).indexOf(String(l.details.id)), d = l.data, e = val(d.energy_used), v = [0, 0, 0, 0, 0, 0, 0, 0], g = [0, 0, 0, 0];
      v[n] = e; g[n] = e; v[n + 4] = val(d[GYM[l.details.id] + '_increased']) || find(d, /increased$/i) || Math.max(0, find(d, /after$/i) - find(d, /before$/i));
      add(D.gym, dayOf(l.timestamp), v); add(D.gyms, val(d.gym), g); act(D, l.timestamp);
    } },
    { id: 'stocks', text: 'stock payouts and bank', ids: [5530, 5531, 5534, 5535, 5536, 5537, 5450, 5451], pages: 20, take: (l, D) => {
      const d = l.data, id = l.details.id;
      if (id === 5450 || id === 5451) { D.bank.push([l.timestamp, id === 5450 ? 1 : 0, val(d.amount), val(d.worth), val(d.percent), val(d.duration)]); return; }
      const i = itemsOf(d)[0] || [0, 0], m = id === 5531 ? pick(d, CASH) : find(d, /energy|nerve|happy|point/i);
      D.payouts.push([l.timestamp, id, val(d.stock), m, i[0], i[1]]); if (id === 5531) led(D, l.timestamp, 'stockCash', m);
    } },
    { id: 'pay', text: 'job and faction pay', ids: [6220, 6221, 6222, 6793, 6795, 6738], pages: 25, take: (l, D) => { const m = pick(l.data, CASH); if (l.details.id < 6700) led(D, l.timestamp, 'pay', m); else if (l.details.id !== 6738 || m > 0) led(D, l.timestamp, 'faction', m); } },
    { id: 'home', text: 'property costs', titles: /^(property upkeep|property rental market (rent|extension accept) (renter|owner)|gym purchase)$/i, pages: 10, take: (l, D) => { const m = pick(l.data, CASH), inn = /owner$/i.test(l.details.title); D.home.push([l.timestamp, l.details.id, m, val(l.data.days), val(l.data.property)]); led(D, l.timestamp, inn ? 'homeIn' : 'homeOut', m); } },
    { id: 'buy', text: 'things you bought', ids: [1112, 1225, 4200], pages: 60, take: (l, D) => {
      const its = itemsOf(l.data), n = its.reduce((s, i) => s + i[1], 0) || 1, t = val(l.data.cost_total) || val(l.data.cost_each) * n;
      led(D, l.timestamp, 'buys', t); act(D, l.timestamp); for (const i of its) perItem(D.bought, i[0], l.timestamp, [i[1], Math.round(t * i[1] / n)]);
    } },
    { id: 'sell', text: 'things you sold', ids: [1113, 1226, 4210, 4322], pages: 100, take: (l, D) => {
      // On the Item Market, cost_total is what you received: the fee is already taken off
      const its = itemsOf(l.data), n = its.reduce((s, i) => s + i[1], 0) || 1, fee = val(l.data.fee), t = val(l.data.cost_total) || (val(l.data.cost_each) * n - fee) || pick(l.data, CASH);
      led(D, l.timestamp, 'sales', t); led(D, l.timestamp, 'fees', fee); add(D.sellHour, slotOf(l.timestamp) >> 1, [t, 1]);
      const size = t < 1e6 ? 0 : t < 5e6 ? 1 : t < 2e7 ? 2 : t < 5e7 ? 3 : 4;
      add(D.risk, size, [1, D.mugs.some(m => m[0] > l.timestamp && m[0] <= l.timestamp + 300) ? 1 : 0]);
      const abroad = R.tmp.abroad = R.tmp.abroad || D.flights.reduce((o, f) => { f[7].forEach(i => { o[i[0]] = 1; }); return o; }, {});
      for (const i of its) {
        const part = t * i[1] / n, c = unitCost(D, i[0], l.timestamp);
        perItem(D.sold, i[0], l.timestamp, [i[1], Math.round(part), Math.round(fee * i[1] / n)]);
        if (abroad[i[0]]) led(D, l.timestamp, 'travelSales', part); else if (c) led(D, l.timestamp, 'flipProfit', part - c * i[1]); else led(D, l.timestamp, 'otherSales', part);
      }
    } },
    { id: 'cash', text: 'trades, points and museum', ids: [4440, 4441, 4445, 4446, 4800, 4810, 5010, 5011, 7000], pages: 40, take: (l, D) => {
      const id = l.details.id, d = l.data, col = { 4440: 'tradeOut', 4441: 'tradeIn', 4800: 'moneyOut', 4810: 'moneyIn', 5010: 'pointsOut', 5011: 'pointsIn' }[id];
      if (col) led(D, l.timestamp, col, pick(d, CASH));
      else if (id === 7000) D.museum.push([l.timestamp, find(d, /point/i), val(d.quantity) || val(d.qty) || 1]);
      else for (const i of itemsOf(d)) perItem(D.trade, i[0], l.timestamp, id === 4445 ? [i[1], 0] : [0, i[1]]);
    } },
    { id: 'crime', text: 'crimes', ids: [9010, 9015, 9020, 9025, 9052, 9056, 9150, 9154, 9155, 9160], pages: 30, days: 60, take: (l, D) => {
      const d = l.data, bad = l.details.id >= 9150, m = val(d.money_gained);
      add(D.crime, String(d.crime_action || 'other').slice(0, 60), [1, bad ? 1 : 0, val(d.nerve), m]); if (m) led(D, l.timestamp, 'crime', m);
      if (!bad) for (const i of itemsOf(d)) D.loot[i[0]] = (D.loot[i[0]] || 0) + i[1];
      act(D, l.timestamp);
    } },
  ];

  // ---------- the steps ----------
  const readAccount = async () => {
    const A = R.d.account = R.d.account || {};
    const get = async (name, path, params, take) => {
      if (A[name] !== undefined) return;
      try { A[name] = take(await api(path, params)); } catch (e) { if (e.stop) throw e; A[name] = null; note(name, e); }
      save();
    };
    const bar = b => b && [b.current, b.maximum, b.increment, b.interval];
    const gear = g => ({ name: g.name, type: g.type, sub: g.sub_type, slot: g.slot, stats: g.stats, rarity: g.rarity, bonus: (g.bonuses || []).map(b => [b.title, b.value]), mods: (g.mods || []).map(m => m.name) });
    say('Reading your account');
    await get('profile', 'user/profile', {}, j => { const p = j.profile; return { level: p.level, rank: p.rank, age: p.age, donator: p.donator_status, inFaction: !!p.faction_id, property: p.property && p.property.name, awards: p.awards, life: p.life && p.life.maximum }; });
    await get('stats', 'user/battlestats', {}, j => { const o = { total: j.battlestats.total }; for (const k of ['strength', 'defense', 'speed', 'dexterity']) o[k] = [j.battlestats[k].value, j.battlestats[k].modifier]; return o; });
    await get('networth', 'user/networth', {}, j => j.networth);
    await get('money', 'user/money', {}, j => { const m = Object.assign({}, j.money); if (m.faction) m.faction = m.faction.money; return m; });
    await get('bars', 'user/bars', {}, j => ({ energy: bar(j.bars.energy), nerve: bar(j.bars.nerve), happy: bar(j.bars.happy), life: bar(j.bars.life) }));
    await get('cooldowns', 'user/cooldowns', {}, j => j.cooldowns);
    await get('refills', 'user/refills', {}, j => j.refills);
    await get('skills', 'user/skills', {}, j => { const o = {}; for (const s of j.skills) o[s.slug] = s.level; return o; });
    await get('job', 'user/job', {}, j => { const o = Object.assign({}, j.job); if (o.type === 'company') delete o.name; delete o.id; return o; });
    await get('jobpoints', 'user/jobpoints', {}, j => { const o = {}; for (const c of j.jobpoints.companies || []) o[c.company.name] = c.points; return { companies: o, jobs: j.jobpoints.jobs }; });
    await get('work', 'user/workstats', {}, j => j.workstats);
    await get('perks', 'user/perks', {}, j => j.perks);
    await get('rank', 'user/hof', {}, j => { const o = {}; for (const k in j.hof) if (j.hof[k]) o[k] = [j.hof[k].value, j.hof[k].rank]; return o; });
    await get('gym', 'user/gym', {}, j => ({ id: j.gym.id, name: j.gym.name }));
    await get('gyms', 'torn/gyms', {}, j => j.gyms.map(g => [g.id, g.name, g.energy_cost, g.modifiers.strength, g.modifiers.defense, g.modifiers.speed, g.modifiers.dexterity]));
    await get('travel', 'user/travel', {}, j => ({ to: j.travel.destination, method: j.travel.method }));
    await get('capacity', 'user/travelinventory', {}, j => j.travelinventory.capacity);
    await get('gear', 'user/equipment', {}, j => (j.equipment || []).map(gear));
    await get('weaponexp', 'user/weaponexp', {}, j => (j.weaponexp || []).sort((a, b) => b.exp - a.exp).slice(0, 20).map(w => [w.name, w.exp]));
    await get('ammo', 'user/ammo', {}, j => (j.ammo || []).map(a => [a.name, (a.types || []).map(t => [t.type || t.name, t.quantity || t.amount || 0])]));
    await get('totals', 'user/personalstats', { cat: 'all' }, j => j.personalstats);
    await get('listings', 'user/itemmarket', {}, j => j.itemmarket.map(l => [l.item.name, l.price, l.average_price, l.amount]));
    await get('properties', 'user/properties', { limit: 40 }, j => j.properties.map(p => ({ name: p.property.name, happy: p.happy, upkeep: p.upkeep, price: p.market_price, status: p.status, perDay: p.cost_per_day, daysLeft: p.rental_period_remaining })));
    let up = {}; if (A.cars === undefined) try { for (const u of (await api('racing/carupgrades', {})).carupgrades) up[u.id] = u.name; } catch (e) { if (e.stop) throw e; note('car parts', e); }
    await get('cars', 'user/enlistedcars', {}, j => j.enlistedcars.filter(c => !c.is_removed).map(c => ({ name: c.car_item_name, cls: c.class, stats: [c.top_speed, c.acceleration, c.braking, c.handling, c.safety, c.dirt, c.tarmac], races: c.races_entered, wins: c.races_won, points: c.points_spent, parts: (c.parts || []).map(p => up[p] || p) })));
    let names = {}; if (A.stocks === undefined) try {
      R.d.market = [];
      for (const s of (await api('torn/stocks', {})).stocks) { names[s.id] = s; const b = s.bonus || {}; R.d.market.push([s.id, s.acronym, s.market.price, b.requirement, b.frequency, !!b.passive, b.description]); }
    } catch (e) { if (e.stop) throw e; note('stock names', e); }
    await get('stocks', 'user/stocks', {}, j => j.stocks.map(s => { const n = names[s.id] || {}, b = n.bonus || {}, sb = s.bonus || {}; return { id: s.id, code: n.acronym, shares: s.shares, price: n.market && n.market.price, need: b.requirement, passive: b.passive, gives: b.description, blocks: sb.increment, progress: sb.progress, every: sb.frequency, ready: sb.available, paid: Math.round((s.transactions || []).reduce((t, x) => t + x.shares * x.price, 0)) }; }));
    await get('bankRates', 'torn/bank', {}, j => j.bank.map(b => [b.days, b.rate]));
    await get('calendar', 'torn/calendar', {}, j => [].concat(j.calendar.events || [], j.calendar.competitions || []).map(c => [c.title, c.description, c.start, c.end]));
    let mer = {}; if (A.merits === undefined) try { for (const m of (await api('torn/merits', {})).merits) mer[m.id] = m.name; } catch (e) { if (e.stop) throw e; note('merit names', e); }
    await get('merits', 'user/merits', {}, j => ({ used: j.merits.used, free: j.merits.available, honors: j.merits.honors, medals: j.merits.medals, list: j.merits.upgrades.filter(u => u.level).map(u => [mer[u.id] || u.id, u.level]) }));

    A.bag = A.bag || {}; const uids = [];
    for (const cat of ['Primary', 'Secondary', 'Melee', 'Temporary', 'Defensive', 'Drug', 'Energy Drink', 'Booster', 'Plushie', 'Flower']) {
      if (A.bag[cat]) continue;
      try {
        const its = (await api('user/inventory', { cat: cat, limit: 250 })).inventory.items || [], sum = {};
        for (const i of its) { sum[i.name] = (sum[i.name] || 0) + i.amount; if (i.uid && !i.equipped && ['Primary', 'Secondary', 'Melee', 'Defensive'].indexOf(cat) !== -1) uids.push(i.uid); }
        A.bag[cat] = Object.keys(sum).map(n => [n, sum[n]]);
      } catch (e) { if (e.stop) throw e; A.bag[cat] = []; note('inventory ' + cat, e); }
      save();
    }
    A.spare = A.spare || []; // the stats of weapons and armor you own but don't wear
    for (let i = 0; i < Math.min(60, uids.length); i += 20) {
      try { const j = await api('torn/' + uids.slice(i, i + 20).join(',') + '/itemdetails', {}); [].concat(j.itemdetails || []).forEach(g => A.spare.push(gear(g))); }
      catch (e) { if (e.stop) throw e; note('weapon stats', e); }
    }
    save();
  };

  const readLogs = async () => {
    R.d.logs = R.d.logs || JSON.parse(JSON.stringify(EMPTY));
    const D = R.d.logs; let types = null;
    for (const g of GROUPS) {
      if (R.stage['log-' + g.id]) continue;
      say('Reading your log: ' + g.text);
      const from = R.made - (g.days || YEARS2) * DAY;
      const cur = R.cur[g.id] = R.cur[g.id] || { to: R.made, seen: [], page: 0, stuck: 0 };
      try {
        let ids = g.ids;
        if (g.titles) { types = types || (await api('torn/logtypes', {})).logtypes; ids = types.filter(t => g.titles.test(t.title)).map(t => t.id).slice(0, 10); }
        while (ids.length && cur.page < g.pages) {
          const rows = (await api('user/log', { log: ids.join(','), limit: 100, from: from, to: cur.to, timestamp: now() })).log || [];
          const news = rows.filter(l => cur.seen.indexOf(l.id) === -1), oldest = rows.reduce((t, l) => Math.min(t, l.timestamp), cur.to);
          for (const l of news) { l.data = l.data || {}; sample(l); g.take(l, D); }
          cur.page++; cur.stuck = news.length ? 0 : cur.stuck + 1;
          D.reach[g.id] = rows.length ? oldest : from;
          if (!rows.length || cur.stuck > 2 || (!news.length && rows.length < 100)) { D.reach[g.id] = from; break; }
          cur.seen = rows.map(l => l.id); cur.to = news.length ? oldest : oldest - 1; // the same second is asked again so nothing is missed
          save();
        }
      } catch (e) { if (e.stop) { save(); throw e; } note('log ' + g.id, e); }
      if (g.done) g.done(D);
      R.stage['log-' + g.id] = 1; delete R.cur[g.id]; save();
    }
    delete R.tmp.abroad;
  };

  // The minutes before each mug: did you just sell something, get money, or land?
  const readBefore = async () => {
    const M = R.d.logs.mugs, n = Math.min(40, M.length), LAND = 6003, SKIP = [8156, 8161, 8151, 5850, 5450, 1112, 1225, 4200, 4201, 4800, 4440, 5010, 5510];
    for (let i = 0; i < n; i++) {
      if (M[i].length > 3) continue;
      say('Checking what happened before each mug: ' + (i + 1) + ' of ' + n);
      try {
        const rows = (await api('user/log', { from: M[i][0] - 1800, to: M[i][0], limit: 100, timestamp: now() })).log || [];
        const list = []; rows.sort((a, b) => b.timestamp - a.timestamp);
        for (const l of rows) {
          const m = pick(l.data || {}, CASH), id = l.details.id;
          if (SKIP.indexOf(id) !== -1 || (id !== LAND && m < 100000) || list.length >= 6) continue;
          R.titles[id] = l.details.title; list.push([Math.round((M[i][0] - l.timestamp) / 60 * 10) / 10, id, id === LAND ? val(l.data.destination) : m]);
        }
        M[i].push(list);
      } catch (e) { if (e.stop) throw e; M[i].push(null); note('before mug', e); }
      save();
    }
  };

  const RESULT = ['None', 'Attacked', 'Mugged', 'Hospitalized', 'Arrested', 'Looted', 'Lost', 'Stalemate', 'Assist', 'Escape', 'Timeout', 'Special', 'Bounty', 'Interrupted'];
  const readAttacks = async () => {
    say('Reading your attacks');
    const X = R.d.attacks = { inn: [], out: {} }; R.todo = []; const D = R.d.logs;
    const pages = async (path, filters, days, max, size, each) => {
      let to = R.made; const seen = {};
      for (let p = 0; p < max; p++) {
        const a = (await api(path, { filters: filters, limit: size, sort: 'DESC', from: R.made - days * DAY, to: to })).attacks || [];
        for (const k of a) if (!seen[k.id]) { seen[k.id] = 1; each(k); }
        if (a.length < size) return; to = a[a.length - 1].ended;
      }
    };
    try {
      await pages('user/attacksfull', 'incoming', YEARS2, 6, 1000, k => { X.inn.push([k.ended, RESULT.indexOf(k.result), who(k.attacker && k.attacker.id)]); });
      await pages('user/attacksfull', 'outgoing', YEARS2, 6, 1000, k => { add(X.out, dayOf(k.ended), RESULT.map(r => +(r === k.result))); act(D, k.started); });
      let left = 120, inn = 40;
      const queue = (k, mine) => { const m = k.modifiers || {}; R.todo.push([k.code, mine, RESULT.indexOf(k.result), k.ended, m.fair_fight || 0, +!!(k.is_ranked_war || k.is_raid || k.is_territory_war), +!!k.is_stealthed]); };
      await pages('user/attacks', 'outgoing', YEARS2, 2, 100, k => { if (left > 0 && k.code && ['Assist', 'None', 'Interrupted', 'Special'].indexOf(k.result) === -1) { left--; queue(k, 1); } });
      await pages('user/attacks', 'incoming', YEARS2, 1, 100, k => { if (inn > 0 && k.code) { inn--; queue(k, 0); } });
    } catch (e) { if (e.stop) throw e; note('attacks', e); }
  };

  const readFights = async () => {
    const F = R.d.fights = R.d.fights || [], all = R.todo.length + F.length;
    if (!R.tmp.temps && R.todo.length) {
      try { R.tmp.temps = (await api('torn/items', { cat: 'Temporary' })).items.map(t => t.name); } catch (e) { if (e.stop) throw e; R.tmp.temps = []; note('temp names', e); }
    }
    while (R.todo.length) {
      const t = R.todo[0], mine = {}, temps = [[], []]; let turns = 0;
      say('Weapons and temps: fight ' + (F.length + 1) + ' of ' + all);
      try {
        for (const e of (await api('torn/attacklog', { log: t[0] })).attacklog.log || []) {
          const it = (e.attacker && e.attacker.item && e.attacker.item.name) || (e.attacker_item && e.attacker_item.name), my = !!e.attacker && e.attacker.id === me;
          const hit = /hit/i.test(e.action), miss = /miss/i.test(e.action);
          if (my && (hit || miss)) turns++;
          if (!it) continue;
          if (R.tmp.temps.indexOf(it) !== -1) { const s = temps[my ? 0 : 1]; if (s.indexOf(it) === -1) s.push(it); }
          if (my && (hit || miss)) { const m = String(e.text).match(/for ([\d,]+)/); add(mine, it, [+hit, +miss, hit && m ? +m[1].replace(/,/g, '') : 0]); }
        }
      } catch (e) { if (e.stop) throw e; note('fight', e); }
      F.push([t[3], t[1], t[2], turns, mine, temps[0], temps[1], t[4], t[5], t[6]]);
      R.todo.shift(); save();
    }
    delete R.tmp.temps;
  };

  const readRaces = async () => {
    say('Reading your races');
    const X = R.d.races = { tracks: {}, list: [] }, seen = {};
    try {
      for (const t of (await api('racing/tracks', {})).tracks) X.tracks[t.id] = t.title;
      let to = R.made;
      for (let p = 0; p < 8; p++) {
        const rows = (await api('user/races', { limit: 100, sort: 'DESC', to: to })).races || [];
        for (const r of rows) {
          if (seen[r.id]) continue; seen[r.id] = 1;
          const m = (r.results || []).filter(x => x.driver_id === me)[0] || {};
          X.list.push([r.schedule.start, r.track_id, +!!r.is_official, r.laps, r.participants.current, m.position || 0, m.car_item_name || '', m.best_lap_time || 0, m.race_time || 0, r.skill_gain || 0, +!!m.has_crashed]);
        }
        if (rows.length < 100) break;
        to = rows[rows.length - 1].schedule.start; if (to < R.made - YEARS2 * DAY) break;
      }
    } catch (e) { if (e.stop) throw e; note('races', e); }
  };

  // Names and today's market price for every item that shows up
  const readItems = async () => {
    say('Looking up item names and prices');
    const L = R.d.logs, ids = {}, size = o => Object.keys(o).reduce((t, k) => t + o[k][1], 0);
    L.flights.forEach(f => f[7].forEach(i => { ids[i[0]] = 1; })); L.payouts.forEach(p => { if (p[4]) ids[p[4]] = 1; });
    for (const k of ['sold', 'bought']) { // keep the 150 biggest items by name, add up the rest
      const rest = L[k].rest || {}, all = Object.keys(L[k]).filter(i => i !== 'rest').sort((a, b) => size(L[k][b]) - size(L[k][a]));
      all.slice(0, 150).forEach(i => { ids[i] = 1; });
      all.slice(150).forEach(i => { for (const m in L[k][i]) add(rest, m, L[k][i][m]); delete L[k][i]; });
      if (Object.keys(rest).length) L[k].rest = rest;
    }
    Object.keys(L.trade).forEach(i => { ids[i] = 1; }); Object.keys(L.loot).sort((a, b) => L.loot[b] - L.loot[a]).slice(0, 80).forEach(i => { ids[i] = 1; }); ids[206] = 1;
    try {
      const all = (await api('torn/items', { cat: 'All' })).items, X = R.d.items = {}, byName = {};
      R.d.abroad = []; R.d.cans = [];
      for (const t of all) {
        const v = t.value || {}; byName[t.name.toLowerCase()] = v.market_price || 0;
        if (ids[t.id]) X[t.id] = [t.name, v.market_price || 0, t.type];
        for (const h of v.shops || []) if (h.country !== 'Torn' && h.buy_price) R.d.abroad.push([t.id, t.name, h.country, h.buy_price, v.market_price || 0, t.type]); // what each country sells
        if (t.type === 'Energy Drink') R.d.cans.push([t.name, t.effect, v.market_price || 0]);
      }
      for (const m of R.d.market || []) { const g = String(m[6] || '').match(/^([\d,]+)\s*x\s+(.+)$/i); m[7] = g ? +g[1].replace(/,/g, '') * (byName[g[2].trim().toLowerCase()] || 0) : 0; } // what an item payout is worth
    } catch (e) { if (e.stop) throw e; note('items', e); }
  };

  const HIST = ['networth', 'strength', 'defense', 'speed', 'dexterity', 'xantaken', 'racingskill', 'traveltimes', 'timespenttraveling', 'refills'];
  const readHistory = async () => {
    const H = R.d.hist = R.d.hist || { names: HIST, rows: {} }, days = [];
    for (let i = 0; i <= 90; i++) days.push(i);
    for (let i = 97; i <= YEARS2 + 5; i += 7) days.push(i);
    for (let k = 0; k < days.length; k++) {
      const ts = R.made - days[k] * DAY, id = dayOf(ts);
      if (H.rows[id]) continue;
      say('Building your 2-year history: ' + (k + 1) + ' of ' + days.length);
      try {
        const got = {}; for (const s of (await api('user/personalstats', { stat: HIST.join(','), timestamp: ts })).personalstats || []) got[s.name] = s.value;
        H.rows[id] = HIST.map(n => (got[n] === undefined ? null : got[n]));
      } catch (e) { if (e.stop) throw e; H.rows[id] = []; note('history', e); }
      if (k % 10 === 0) save();
    }
  };

  // [id, what it does, roughly how many calls]
  const STEPS = [['account', readAccount, 46], ['logs', readLogs, 320], ['before', readBefore, 40], ['attacks', readAttacks, 6], ['races', readRaces, 5], ['items', readItems, 1], ['history', readHistory, 183], ['fights', readFights, 160]];

  const start = async () => {
    if (running) return;
    running = true; stopAsked = false; problem = ''; packed = ''; say('Checking your key');
    let lock = null; try { lock = await navigator.wakeLock.request('screen'); } catch (e) { /* not on this phone */ }
    try {
      const info = (await api('key/info', {})).info, lvl = (info.access && info.access.level) || 0;
      if (lvl < 4 && (info.selections.user || []).indexOf('log') === -1) { needKey = true; throw new Error(PDA_KEY === key ? 'Your Torn PDA key can\'t read your log. Paste a Full Access key below.' : 'That key can\'t read your log. It must be a Full Access key.'); }
      needKey = false; me = info.user.id;
      for (const s of STEPS) if (!R.stage[s[0]]) { stepId = s[0]; await s[1](); R.stage[s[0]] = 1; save(); }
      R.stage.all = 1; R.took = now() - R.made; save(); say('Done.');
    } catch (e) {
      if (e.stop) say('Paused. You can continue any time in the next 3 days.');
      else { problem = e.code === 2 ? 'Torn says that key is wrong. Check it and try again.' : e.message; if (e.code === 2) needKey = true; say(''); }
    }
    if (lock) try { lock.release(); } catch (e) { /* fine */ }
    stepId = ''; running = false; await pack(); draw();
  };

  // ---------- the result ----------
  const pack = async () => {
    if (!Object.keys(R.d).length) { packed = ''; return; }
    let tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { /* unknown */ }
    const text = JSON.stringify({ v: 1, made: R.made, tz: tz, offset: -new Date().getTimezoneOffset(), finished: !!R.stage.all, stages: Object.keys(R.stage), notes: R.notes, results: RESULT, columns: COL, titles: R.titles, samples: R.samples, data: R.d }, (k, v) => (typeof v !== 'number' || Number.isInteger(v) ? v : Math.abs(v) < 100 ? Math.round(v * 1e4) / 1e4 : Math.round(v * 10) / 10));
    packed = text;
    try { // made small, so a phone can copy it
      const zip = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      let s = ''; for (let i = 0; i < zip.length; i += 8192) s += String.fromCharCode.apply(null, zip.subarray(i, i + 8192));
      packed = 'TORN1:' + btoa(s) + ':END';
    } catch (e) { /* older phone: plain text works too */ }
  };

  // ---------- the box on the Settings page ----------
  let message = '', problem = '', needKey = !key, box = null, shown = '';
  const say = t => { message = t; draw(); };
  const el = (tag, props, kids) => { const n = Object.assign(document.createElement(tag), props || {}); (kids || []).forEach(k => n.append(k)); return n; };
  const css = '.tar{margin:0 0 12px;padding:14px;border-radius:10px;border:1px solid #b9c2d6;background:#fff;color:#1d2433;font:14px/1.5 Arial,sans-serif;text-align:left}.tar *{box-sizing:border-box}.tar b.t{display:block;font-size:17px;margin-bottom:4px}.tar p{margin:6px 0}.tar small{color:#5d6780;font-size:12px;display:block;margin-top:10px}.tar button{min-height:44px;padding:0 18px;margin:8px 8px 0 0;border:0;border-radius:8px;background:#3557c9;color:#fff;font:bold 15px Arial,sans-serif;cursor:pointer}.tar button.q{background:#e3e7f1;color:#1d2433}.tar input{width:100%;height:44px;font-size:16px;padding:0 12px;border:1px solid #9aa5bf;border-radius:8px;background:#fff;color:#111;margin-top:6px}.tar .bar{height:8px;border-radius:4px;background:#dde2ee;margin:8px 0;overflow:hidden}.tar .bar i{display:block;height:100%;background:#3557c9}.tar .bad{color:#b3261e;font-weight:bold}.tar .ok{color:#1a7f43;font-weight:bold}.tar textarea{width:100%;height:90px;font-size:12px;margin-top:8px}'
    + 'body.dark-mode .tar{background:#262b36;color:#eceff6;border-color:#46506a}body.dark-mode .tar small{color:#a3adc4}body.dark-mode .tar button.q{background:#3a4257;color:#fff}body.dark-mode .tar .bar{background:#3a4257}body.dark-mode .tar .bad{color:#ff9d94}body.dark-mode .tar .ok{color:#6fdc9b}';

  const draw = () => {
    if (!box) return;
    const all = !!R.stage.all, any = Object.keys(R.d).length > 0;
    const total = STEPS.reduce((t, s) => t + s[2], 0), done = STEPS.reduce((t, s) => t + (R.stage[s[0]] ? s[2] : Math.min(s[2] * 0.95, R.count[s[0]] || 0)), 0);
    const view = [running, all, any, needKey, problem, packed.length].join('|');
    if (view !== shown) { // rebuilt only when the buttons change, so typing is never lost
      shown = view; const old = box.querySelector('input'), typed = old ? old.value : '';
      box.textContent = '';
      box.append(el('b', { className: 't', textContent: 'Account reader' }));
      box.append(el('p', { textContent: all ? 'Everything is read. Copy it, then paste it into your dashboard.' : 'Reads your own account for your dashboard. It takes about 10 minutes. Keep this page open; you can pause.' }));
      if (problem) box.append(el('p', { className: 'bad', textContent: problem }));
      if (needKey && !running) box.append(el('input', { type: 'password', placeholder: 'Paste your Full Access API key', autocomplete: 'off', value: typed }));
      box.append(el('p', { className: 'msg' }), el('div', { className: 'bar' }, [el('i')]));
      const row = el('div');
      if (running) row.append(el('button', { className: 'q', textContent: 'Pause', onclick: () => { stopAsked = true; say('Pausing...'); } }));
      else if (!all) row.append(el('button', { textContent: any ? 'Continue' : 'Read my account', onclick: () => {
        if (needKey) { key = (box.querySelector('input').value || '').trim(); if (!/^\w{16}$/.test(key)) { problem = 'A Torn key has 16 letters and numbers.'; draw(); return; } }
        start();
      } }));
      if (!running && packed) row.append(el('button', { textContent: all ? 'Copy my data' : 'Copy what I have', className: all ? '' : 'q', onclick: copy }));
      if (!running && any) row.append(el('button', { className: 'q', textContent: 'Start over', onclick: () => { R = fresh(); message = ''; problem = ''; packed = ''; try { localStorage.removeItem(STORE); } catch (e) { /* fine */ } draw(); } }));
      box.append(row, el('div', { className: 'out' }));
      box.append(el('small', { textContent: 'Your key is only sent to api.torn.com and is not saved. Your progress stays on this device for up to 3 days. The copied text has no key, no player names and no player IDs.' }));
    }
    const left = Math.max(1, Math.round((total - done) * GAP / 60000));
    box.querySelector('.msg').textContent = message + (running && done > 5 ? ' (about ' + left + ' min left)' : '');
    box.querySelector('.bar i').style.width = (all ? 100 : Math.max(1, 100 * done / total)) + '%';
  };

  const copy = async () => {
    const out = box.querySelector('.out'), text = packed; out.textContent = '';
    let ok = false; try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { /* try the old way */ }
    if (!ok) {
      const area = el('textarea', { value: text, readOnly: true }); out.append(area); area.focus(); area.setSelectionRange(0, text.length);
      try { ok = document.execCommand('copy'); } catch (e) { /* by hand */ }
      if (ok) area.remove();
    }
    out.prepend(el('p', { className: ok ? 'ok' : 'bad', textContent: ok ? 'Copied (' + Math.max(1, Math.round(text.length / 1024)) + ' KB). Now open your dashboard, tap "Add my data" and paste.' : 'Hold your finger on the box below, tap Select all, then Copy.' }));
  };

  const place = () => {
    if (box && document.contains(box)) return;
    const home = document.querySelector('.content-wrapper') || document.querySelector('#mainContainer') || document.body;
    if (!home) return;
    if (!document.getElementById('tar-css')) document.head.append(el('style', { id: 'tar-css', textContent: css }));
    box = el('div', { className: 'tar' }); shown = ''; home.prepend(box); draw();
  };
  if (R.stage.all) message = 'Done.'; else if (Object.keys(R.d).length) message = 'Paused. Tap Continue to finish.';
  place(); setInterval(place, 1500); // Torn redraws this page now and then
  pack().then(draw);
})();
