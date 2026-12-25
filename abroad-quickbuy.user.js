// ==UserScript==
// @name         Torn Abroad Quick-Buy
// @namespace    ts.abroad-quickbuy
// @version      0.5.0
// @description  Abroad shop only: Xanax on top, sections you can move and minimize, and a small pill. One tap opens the buy box and fills in the max. You press BUY yourself. PC (Tampermonkey) + Torn PDA.
// @match        https://www.torn.com/page.php?sid=travel*
// @run-at       document-end
// @grant        none
// @updateURL    https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/abroad-quickbuy.user.js
// @downloadURL  https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/abroad-quickbuy.user.js
// ==/UserScript==

(function () {
  'use strict';
  const VERSION = 'v0.5.0';
  // Only on Torn's travel page, where the abroad shop is. Anywhere else (stock market, items…) do nothing at all.
  if (!/[?&]sid=travel(?![a-z])/i.test(location.href) && !document.getElementById('travel-root')) return;
  if (window.__tqbLoaded) return;
  window.__tqbLoaded = true;

  // ---------- tiny storage (pill position, section order, minimized sections) ----------
  const LS = 'tqb_v2';
  let store = {};
  try { store = JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { store = {}; }
  const save = () => { try { localStorage.setItem(LS, JSON.stringify(store)); } catch (e) {} };

  // ---------- helpers ----------
  const txt = el => ((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
  const num = s => { const m = String(s || '').replace(/,/g, '').match(/\d+/); return m ? parseInt(m[0], 10) : null; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const buzz = () => { try { navigator.vibrate && navigator.vibrate(25); } catch (e) {} };
  const label = b => (txt(b) || b.value || '').trim();
  const clsOf = el => { const c = el.className; return (c && c.baseVal !== undefined ? c.baseVal : c) || ''; };
  const ROOT = () => document.getElementById('travel-root') || document.body;   // Torn's travel page box
  const rootText = () => (ROOT().textContent || '').replace(/\s+/g, ' ');       // cheap (no layout)
  // the abroad shop is open (not the travel agency, not the flight screen)
  const atShop = () => !!document.querySelector('.travel-home, .travel-home-header-button') ||
    document.body.dataset.abroad === 'true' || !!ROOT().querySelector('[class*="stockTableWrapper"]');
  let bar = null;
  const isOurs = el => !!(bar && bar.contains(el));
  const clickables = () => [...document.querySelectorAll('button, a, input[type=submit], [role=button]')].filter(b => !isOurs(b));
  function waitFor(fn, timeout = 1500, every = 15) {
    return new Promise(res => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const v = fn();
        if (v) { clearInterval(iv); res(v); }
        else if (Date.now() - t0 > timeout) { clearInterval(iv); res(null); }
      }, every);
    });
  }

  // ---------- read the abroad shop ----------
  function itemName(row) {
    const img = row.querySelector('img[alt]');
    if (img && img.alt.trim() && !/^\d+$/.test(img.alt.trim())) return img.alt.trim();
    const n = row.querySelector('[class*="name" i]');
    if (n && txt(n) && !/\$/.test(txt(n))) return txt(n);
    const parts = (row.innerText || '').split('\n').map(s => s.trim())
      .filter(s => /[a-z]/i.test(s) && !/\$|:|^buy$|stock|^max$/i.test(s));
    return parts[0] || null;
  }

  function stockOf(row) {
    const s = row.querySelector('[class*="stck" i], [class*="stock" i]');
    if (s) { const n = num(txt(s)); if (n != null) return n; }
    const cells = [...row.querySelectorAll('*')].filter(el => !el.children.length && /^[\d,]+$/.test(txt(el)));
    return cells.length ? num(txt(cells[cells.length - 1])) : null;
  }

  function buyControls() {
    let c = [...ROOT().querySelectorAll('button, a, [role=button], [class*="cart" i], [class*="buy" i], [aria-label*="buy" i], [title*="buy" i]')]
      .filter(el => !isOurs(el) && el.offsetParent !== null && el.offsetWidth > 0 && el.offsetWidth < 160)
      .filter(el => /^buy$/i.test(label(el)) || /cart|buy/i.test(clsOf(el)) ||
        /buy/i.test(el.getAttribute('aria-label') || '') || /buy/i.test(el.getAttribute('title') || ''));
    c = c.filter(el => !c.some(o => o !== el && el.contains(o)));
    const icons = c.filter(el => !label(el));
    return icons.length >= 2 ? icons : c;
  }

  // header rows: groups of visible labels "Item Name Cost Profit Stock Buy", by their position on screen
  let HEADERS = null;
  function readHeaders() {
    const labels = [...ROOT().querySelectorAll('div, span, li, th, td, p, a, b, strong')]
      .filter(el => !isOurs(el) && el.offsetParent !== null && /^(item|name|cost|profit|stock|buy)$/i.test(txt(el)) &&
        ![...el.children].some(c => txt(c) === txt(el)))
      .map(el => { const r = el.getBoundingClientRect(); return { k: txt(el).toLowerCase(), cx: (r.left + r.right) / 2, top: r.top, bottom: r.bottom }; })
      .filter(h => h.cx > 0);
    const groups = [];
    for (const h of labels) {
      let g = groups.find(g => Math.abs(g.top - h.top) < 8);
      if (!g) { g = { top: h.top, bottom: h.bottom, cols: {} }; groups.push(g); }
      g.cols[h.k] = h.cx;
    }
    HEADERS = groups.filter(g => g.cols.stock != null && g.cols.cost != null);
  }

  // the text in one column of a row, on the row's own line (not the info line under it)
  function colText(row, buyEl, key) {
    const rr = buyEl.getBoundingClientRect();
    const g = (HEADERS || []).filter(h => h.bottom <= rr.top + 4).sort((a, b) => b.top - a.top)[0];
    if (!g || g.cols[key] == null) return null;
    const order = ['item', 'name', 'cost', 'profit', 'stock', 'buy'].filter(k => g.cols[k] != null);
    const i = order.indexOf(key);
    const left = i > 0 ? (g.cols[order[i - 1]] + g.cols[key]) / 2 : -1e9;
    const right = i < order.length - 1 ? (g.cols[key] + g.cols[order[i + 1]]) / 2 : 1e9;
    const tw = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let out = '', n;
    while ((n = tw.nextNode())) {
      const t = n.nodeValue.trim();
      if (!t || !n.parentElement || n.parentElement.offsetParent === null) continue;
      const rg = document.createRange(); rg.selectNodeContents(n);
      const r = rg.getBoundingClientRect();
      if (!r.width) continue;
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      if (cy >= rr.top - 30 && cy <= rr.bottom + 30 && cx >= left && cx <= right) out += t;
    }
    return out;
  }

  let CTRLS = [];
  function findRows() {
    const ctrls = CTRLS;
    const rows = [];
    for (const b of ctrls) {
      let row = b.parentElement, ok = false;
      for (let i = 0; i < 8 && row; i++) {
        if (ctrls.filter(c => row.contains(c)).length > 1) break;
        if (/\$\s?[\d,]+/.test(row.textContent || '')) { ok = true; break; }
        row = row.parentElement;
      }
      if (!ok) continue;
      const name = itemName(row);
      if (!name || name.length > 40) continue;
      // Torn's stock cell is "<span srOnly>stock </span>1,609"; if it ever changes, read the Stock column by position
      const stCell = row.querySelector('[data-tt-content-type="stock"]') ||
        [...row.querySelectorAll('[class*="srOnly" i]')].map(x => /^stock/i.test(txt(x)) ? x.parentElement : null).find(Boolean);
      const sc = stCell ? null : (HEADERS || readHeaders(), colText(row, b, 'stock'));
      const stock = stCell ? num(txt(stCell)) : (sc && /\d/.test(sc) ? num(sc) : stockOf(row));
      rows.push({ row, buy: b, name, stock });
    }
    return rows;
  }

  // ---------- sort + hide (only changes what you see) ----------
  function setHidden(el, h) {
    if (!el) return;
    if (h) { if (!el.dataset.tqbHid) { el.dataset.tqbHid = '1'; el.style.setProperty('display', 'none', 'important'); } }
    else if (el.dataset.tqbHid) { delete el.dataset.tqbHid; el.style.removeProperty('display'); }
  }
  let rows = [];

  // ---------- minimize whole sections: tap "General Store", "Arms Dealer" or "Black Market" ----------
  if (!store.min) store.min = {};
  if (!store.pins) store.pins = ['xanax'];          // always first, and what the pill is for
  const isPinned = r => store.pins.includes(r.name.toLowerCase());
  const SEC_RE = /^(general store|arms dealer|black market)$/i;
  let SECS = [];
  function readSections() {
    SECS = [];
    const titles = [...ROOT().querySelectorAll('div, span, h1, h2, h3, h4, h5, p, a, b, strong')]
      .filter(el => !isOurs(el) && SEC_RE.test(txt(el)) && ![...el.children].some(c => SEC_RE.test(txt(c))));
    for (const title of titles) {
      // the smallest box around the title that also holds that section's items
      let box = title.parentElement;
      while (box && box !== document.body && !CTRLS.some(c => box.contains(c))) box = box.parentElement;
      if (!box || box === document.body) continue;
      if (CTRLS.filter(c => box.contains(c)).length === CTRLS.length && titles.length > 1) continue; // too big
      const keep = [...box.children].find(ch => ch.contains(title));
      SECS.push({ name: txt(title), title, box, rest: [...box.children].filter(ch => ch !== keep) });
    }
  }
  if (!store.secOrder) store.secOrder = [];          // e.g. ['black market', 'general store', 'arms dealer']
  function applySections() {
    // order: your saved order first, then any section not saved yet, in Torn's order
    const names = SECS.map(x => x.name.toLowerCase());
    const order = store.secOrder.filter(n => names.includes(n)).concat(names.filter(n => !store.secOrder.includes(n)));
    // each section's outer box = the biggest box around it that holds no other section
    const unitOf = sec => { let u = sec.box;
      while (u.parentElement && u.parentElement !== document.body && SECS.filter(o => u.parentElement.contains(o.title)).length === 1) u = u.parentElement;
      return u; };
    const units = SECS.map(sec => ({ sec, u: unitOf(sec) }));
    const par = units.length > 1 && units.every(x => x.u.parentElement === units[0].u.parentElement) ? units[0].u.parentElement : null;
    if (par && par.dataset.tqbSecFlex !== 'no') {
      if (!par.dataset.tqbSecFlex) {
        const cs = getComputedStyle(par);
        if (cs.display === 'block' || (cs.display === 'flex' && cs.flexDirection === 'column')) {
          par.dataset.tqbSecFlex = '1'; par.style.setProperty('display', 'flex'); par.style.setProperty('flex-direction', 'column');
        } else par.dataset.tqbSecFlex = 'no';
      }
      if (par.dataset.tqbSecFlex === '1') {
        let seen = false;
        for (const c of par.children) {
          const x = units.find(y => y.u === c);
          if (x) { seen = true; c.style.setProperty('order', String(order.indexOf(x.sec.name.toLowerCase()))); }
          else c.style.setProperty('order', seen ? '100' : '-100');   // things above the shop stay above, below stay below
        }
      }
    }
    // ▲ button after each title (not inside it)
    for (const sec of SECS) {
      const k = sec.name.toLowerCase();
      let up = sec.title.nextElementSibling;
      if (!up || !up.classList.contains('tqb-up')) {
        up = document.createElement('button'); up.type = 'button'; up.className = 'tqb-up';
        up.setAttribute('aria-label', 'Move section up'); up.textContent = '▲';
        sec.title.insertAdjacentElement('afterend', up);
      }
      up.dataset.k = k;
      up.style.visibility = order.indexOf(k) === 0 ? 'hidden' : '';
    }
  }
  function moveUp(k) {
    const names = SECS.map(x => x.name.toLowerCase());
    const order = store.secOrder.filter(n => names.includes(n)).concat(names.filter(n => !store.secOrder.includes(n)));
    const i = order.indexOf(k);
    if (i > 0) { [order[i - 1], order[i]] = [order[i], order[i - 1]]; store.secOrder = order; save(); buzz(); scan(); }
  }
  function applyMinimize() {
    for (const sec of SECS) {
      const min = !!store.min[sec.name.toLowerCase()];
      sec.title.dataset.tqbSec = '1';
      if (min) sec.title.dataset.tqbMin = '1'; else delete sec.title.dataset.tqbMin;
      sec.rest.forEach(el => { if (!el.classList.contains('tqb-up')) setHidden(el, min); });
    }
  }
  document.addEventListener('pointerdown', () => unlockAudio(), { once: true, capture: true });
  // one listener for all section titles (works even if Torn redraws the page)
  document.addEventListener('click', e => {
    const upBtn = e.target.closest && e.target.closest('.tqb-up');
    if (upBtn) { e.preventDefault(); e.stopPropagation(); moveUp(upBtn.dataset.k); return; }
    const t = e.target.closest && e.target.closest('[data-tqb-sec]');
    if (!t) return;
    const k = txt(t).toLowerCase();
    store.min[k] = !store.min[k];
    save(); buzz(); scan();
  }, true);

  function arrange() {
    readSections();
    applyMinimize();
    applySections();
    // move pinned rows to the top of their section (CSS order only, page code isn't moved).
    // Torn may wrap each row (row + its item-info panel) in its own box, so climb to the box
    // whose parent holds several rows, and reorder there.
    const unitOf = r => {
      let u = r.row;
      while (u.parentElement && u.parentElement !== document.body &&
        rows.filter(x => u.parentElement.contains(x.row)).length === 1) u = u.parentElement;
      return u;
    };
    const groups = new Map();
    for (const r of rows) { const u = unitOf(r); const par = u.parentElement; if (!par) continue;
      if (!groups.has(par)) groups.set(par, new Map()); groups.get(par).set(u, r); }
    for (const [par, units] of groups) {
      if (units.size < 2 || par.dataset.tqbFlex === 'no') continue;
      if (!par.dataset.tqbFlex) {
        const cs = getComputedStyle(par);
        if (cs.display === 'block' || (cs.display === 'flex' && cs.flexDirection === 'column')) {
          par.dataset.tqbFlex = '1'; par.style.setProperty('display', 'flex'); par.style.setProperty('flex-direction', 'column');
        } else { par.dataset.tqbFlex = 'no'; continue; }
      }
      let seenRow = false, cur = 0;
      for (const c of par.children) {
        const rr = units.get(c);
        if (rr) { seenRow = true; cur = isPinned(rr) ? -1 : 0; }
        c.style.setProperty('order', String(seenRow ? cur : -2));   // headers stay on top, extras stay under their row
      }
    }
  }

  // ---------- Torn's buy box ("Do you want to buy Xanax for $690,200?") ----------
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const rowOf = name => rows.find(r => same(r.name, name));
  const shown = el => !!el && el.offsetParent !== null && el.offsetWidth > 0;
  // The Qty field. Careful: Torn puts an invisible button-type input (its up-arrow) right before it.
  // Versions up to 0.4.6 read that one by mistake, so they never saw the number in the field.
  const isQty = i => /^(text|number|tel)$/.test(i.type) && !isOurs(i) && shown(i);
  const qtyIn = el => (el && [...el.querySelectorAll('input')].find(isQty)) || null;
  const buyIn = el => (el && [...el.querySelectorAll('button, [role=button], input[type=submit]')].find(b => /^buy$/i.test(label(b)) && shown(b))) || null;
  const isOff = b => !!b.disabled || b.getAttribute('aria-disabled') === 'true' || /(^|\s)disabled(___\S*)?(\s|$)/i.test(clsOf(b));

  function openBox(name) {
    for (const input of [...ROOT().querySelectorAll('input')].filter(isQty)) {
      let p = input.parentElement;
      for (let k = 0; k < 9 && p && p !== ROOT(); k++, p = p.parentElement) {
        const m = txt(p).match(/want to buy\s*(.+?)\s*for\s*\$/i);
        if (m) {
          const item = m[1].replace(/^[\d,]+\s*x?\s+/i, '');      // "20x Xanax" → "Xanax"
          if (!name || same(item, name)) return { box: p, input, item };
          break;
        }
        if (p.tagName === 'LI') break;                            // one list entry = one item, never read the neighbour
      }
    }
    return null;
  }
  // where the number goes: the open buy box (phone), or the Qty field that's already in the row (PC)
  function fieldFor(name) {
    const ob = openBox(name);
    if (ob) return { box: ob.box, input: ob.input, buy: buyIn(ob.box) };
    const r = rowOf(name), input = r && qtyIn(r.row);
    return input ? { box: r.row, input, buy: buyIn(r.row) } : null;
  }
  const qtyOf = f => (f && num(f.input.value)) || 0;
  const filled = f => qtyOf(f) > 0 && !(f.buy && isOff(f.buy));   // a number in the field AND Torn's BUY lit up

  // What the pill is about: the item whose buy box is open, otherwise your pinned item (Xanax). Never anything else.
  function currentTarget() {
    const ob = openBox(null), row = ob ? rowOf(ob.item) : store.pins.map(rowOf).find(Boolean);
    if (!ob && !row) return null;
    const name = ob ? ob.item : row.name, f = fieldFor(name);
    return { name, fromBox: !!ob, stock: row ? row.stock : null, qty: filled(f) ? qtyOf(f) : 0 };
  }

  // ---------- the most you can buy: room left, stock, and cash ----------
  let infoEl = null;
  function infoText() {                                           // "You are in Japan and have $25,688,490. You are carrying 1 / 20 items."
    if (!(infoEl && infoEl.isConnected && /carrying/i.test(infoEl.textContent))) {
      infoEl = [ROOT(), document].map(d => [...d.querySelectorAll('[class*="messageContent"], .info-msg-cont .msg')].find(x => /carrying/i.test(x.textContent))).find(Boolean) || null;
    }
    return infoEl ? txt(infoEl) : rootText();
  }
  function carrying() {
    const c = infoText().match(/carrying\s*([\d,]+)\s*\/\s*([\d,]+)/i);
    return c ? { now: num(c[1]), max: num(c[2]), left: Math.max(0, num(c[2]) - num(c[1])) } : null;
  }
  function moneyIn(t) {                                           // "$687,489" / "$20M" → number
    const m = String(t || '').match(/\$\s*([\d,]+(?:\.\d+)?)/);
    if (!m) return null;
    const k = String(t).slice(m.index + m[0].length).match(/^\s*([kmb])(?![a-z])/i);
    return parseFloat(m[1].replace(/,/g, '')) * (k ? { k: 1e3, m: 1e6, b: 1e9 }[k[1].toLowerCase()] : 1);
  }
  function maxFor(f, name) {
    const r = rowOf(name), c = carrying(), purse = document.getElementById('user-money');
    const said = infoText().match(/and have\s*(\$[\d,]+)/i);
    const cash = said ? moneyIn(said[1]) : purse ? num(purse.getAttribute('data-money') || txt(purse)) : null;
    const ask = txt(f.box).match(/for\s*(\$[^?]*)/i);
    const price = (ask && moneyIn(ask[1])) || (r && (moneyIn(txt(r.row.querySelector('[class*="neededSpace"]'))) || moneyIn(txt(r.row)))) || null;
    const own = num(f.input.getAttribute('data-money'));          // Torn's own limit for this field, when it gives one
    const room = own > 0 && (!c || own <= c.left + 5) ? own
      : Math.min(r && r.stock != null ? r.stock : Infinity, c ? c.left : Infinity);
    const n = Math.min(room, cash != null && price > 0 ? Math.floor(cash / price) : Infinity);
    return Number.isFinite(n) ? n : null;
  }

  // ---------- the pill's button: opens the buy box and fills in the max. It never presses BUY, that tap is yours. ----------
  let busy = false, failed = false, fillId = 0;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  function typeQty(input, n, more) {
    setValue.call(input, String(n));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    if (more) input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'End' }));
  }
  function boxBtn(box, re) {
    const leaf = [...box.querySelectorAll('*')].find(el => el.offsetParent !== null &&
      re.test(txt(el)) && ![...el.children].some(c => re.test(txt(c))));
    return leaf ? (leaf.closest('button, a, [role=button]') || leaf) : null;
  }
  // none of these send anything to Torn: they only put a number in the field
  function putQty(f, name, step) {
    const n = maxFor(f, name), max = boxBtn(f.box, /^(fill )?max$/i), arrow = f.box.querySelector('.input-money-symbol');
    if (step === 2 && max) return max.click();                    // Torn PDA's own MAX button
    if (step === 3 && arrow && !qtyOf(f)) return arrow.click();   // Torn's own up-arrow
    if (n) return typeQty(f.input, n, step > 0);
    if (max) max.click(); else if (arrow && !qtyOf(f)) arrow.click();
  }
  // Torn's field isn't always ready the moment the box opens: whatever you put in is wiped a bit later.
  // That's why it needed a second press. So: fill, check that BUY lights up, and fill again if it got wiped.
  async function fillQty(name, id) {
    const t0 = Date.now(); let tries = 0, last = 0, f = null;
    while (id === fillId && Date.now() - t0 < 3000) {
      f = fieldFor(name);
      if (filled(f) && (tries > 1 || qtyOf(f) === maxFor(f, name))) return qtyOf(f);
      if (f && Date.now() - last > 60) { last = Date.now(); putQty(f, name, tries++ % 4); }
      else await sleep(15);
    }
    return qtyOf(fieldFor(name));
  }
  async function keepFilled(name, id) {
    const t0 = Date.now(); let tries = 0;
    while (id === fillId && Date.now() - t0 < 1500) {
      await sleep(40);
      const f = fieldFor(name);
      if (!f || id !== fillId) break;                             // closed, bought, or you touched the page
      if (!filled(f) && maxFor(f, name)) putQty(f, name, tries++ % 4);
    }
    render();
  }
  // if Torn's BUY is off-screen or covered (by this pill, the chat button…), scroll it to a free spot
  function showBuy(name) {
    const free = f => {
      const r = f.buy.getBoundingClientRect(), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!el && (el === f.buy || f.buy.contains(el) || el.contains(f.buy));
    };
    for (const spot of [0.4, 0.3, 0.5, 0.2, 0.6]) {
      const f = fieldFor(name);
      if (!f || !f.buy || free(f)) return;
      const r = f.buy.getBoundingClientRect();
      const by = r.top + r.height / 2 - window.innerHeight * spot;
      try { window.scrollBy({ top: by, behavior: 'instant' }); } catch (e) { window.scrollBy(0, by); }
    }
  }
  function fail(m) { failed = true; msg(m + ' · tap here'); }

  async function fillMax() {
    const name = bar.dataset.target;                              // what the button says is what gets filled, nothing else
    if (busy || !name) return;
    busy = true; failed = false; buzz();
    const id = ++fillId;
    try {
      let r = rowOf(name);
      if (r && !(r.row.isConnected && r.buy.isConnected)) { scan(); r = rowOf(name); }      // Torn just redrew the list
      let f = fieldFor(name);
      if (!f) {
        const sec = r && SECS.find(x => store.min[x.name.toLowerCase()] && x.box.contains(r.row));
        if (sec) { store.min[sec.name.toLowerCase()] = false; save(); scan(); r = rowOf(name); }
        const tapCart = () => {                                   // opens Torn's box, nothing is sent
          const x = rowOf(name), b = x && (x.buy.closest('button, a, [role=button]') || x.buy);
          if (!b || /^buy$/i.test(txt(b))) return false;          // only ever the cart icon, never a button that says BUY
          x.buy.click(); return true;
        };
        const oldBox = () => { const x = rowOf(name), li = x && x.row.closest('li'); return !!li && [...li.querySelectorAll('[class*="buyPanel"]')].some(shown); };
        const hadOld = oldBox();                                  // "You bought 5x Xanax" is still open: the first tap only closes it
        if (!tapCart()) return fail('No cart found');
        f = fieldFor(name) || await waitFor(() => fieldFor(name), hadOld ? 250 : 2500);
        if (!f && hadOld && !oldBox() && tapCart()) f = await waitFor(() => fieldFor(name), 2500);
        if (!f) return fail('Box didn\'t open');
      }
      if (maxFor(f, name) === 0) {
        const c = carrying();
        return msg(c && !c.left ? `Full: ${c.now} / ${c.max}` : r && r.stock === 0 ? 'Sold out' : 'Not enough cash');
      }
      const q = await fillQty(name, id);
      if (id !== fillId) return;                                  // you took over
      if (!q) return fail('Not filled');
      lastMsg = '';
      if (!filled(fieldFor(name))) msg(`Qty ${q} · press BUY`);
      showBuy(name);
      keepFilled(name, id);
    } finally { busy = false; render(); }
  }
  // the moment you press or type something yourself (Qty, BUY, another cart…), the script keeps its hands off
  ['pointerdown', 'click', 'keydown'].forEach(ev => document.addEventListener(ev, e => {
    if (!e.isTrusted || isOurs(e.target)) return;
    if (ev !== 'pointerdown' || (e.target.closest && e.target.closest('input, button, a, form'))) fillId++;    // a scroll is not a press
  }, true));

  // when YOU press Torn's BUY: only show how fast it was after the restock
  const boughtCount = () => (rootText().match(/\bbought\b|\bpurchased\b/gi) || []).length;
  document.addEventListener('click', e => {
    const name = e.isTrusted && !isOurs(e.target) && (openBox(null) || {}).item;
    const f = name && fieldFor(name);
    if (!f || !f.buy || !f.buy.contains(e.target) || !qtyOf(f)) return;
    const q = qtyOf(f), n0 = boughtCount(), took = seenAt && Date.now() - seenAt < 120000 ? ` in ${fmt(Date.now() - seenAt)}` : '';
    waitFor(() => boughtCount() > n0, 4000, 100).then(ok => { if (ok) msg(`Bought ${q} ✓${took}`); });
  }, true);

  function pressConfirm(before, timeout = 1200) {
    return waitFor(() => {
      const yes = clickables().find(b => !before.has(b) && b.offsetParent !== null && /^(yes|confirm)$/i.test(label(b)));
      if (yes) { yes.click(); return true; }
      return null;
    }, timeout);
  }

  // ---------- timing + restock alert ----------
  let seenAt = 0, lastStock = null, audio = null;
  const fmt = ms => (ms / 1000).toFixed(1) + 's';
  function unlockAudio() { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume && audio.resume(); } catch (e) {} }
  function beep() {
    try {
      if (!audio) return;
      [0, 0.18].forEach(d => { const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = 1320; g.gain.value = 0.25; o.connect(g); g.connect(audio.destination);
        o.start(audio.currentTime + d); o.stop(audio.currentTime + d + 0.12); });
    } catch (e) {}
  }
  function watchRestock() {
    const pin = store.pins[0];
    const row = pin && rows.find(r => same(r.name, pin));
    const st = row ? (row.stock || 0) : null;
    if (st > 0 && lastStock === 0) {            // just restocked: alert only
      seenAt = Date.now(); beep(); buzz(); buzz();
      if (bar) { bar.classList.add('flash'); setTimeout(() => bar && bar.classList.remove('flash'), 2500); }
    }
    if (st !== null) lastStock = st;
  }

  async function flyBack() {
    if (busy) return;
    const b = clickables().find(x => /(travel|fly|return|go)\s*(back|home)|back to torn|return to torn/i.test(label(x)));
    if (!b) return msg('Fly back button not found');
    busy = true; buzz();
    const before = new Set(clickables());
    b.click();
    await pressConfirm(before);
    msg('Fly back pressed');
    setTimeout(() => { busy = false; }, 800);
  }

  // ---------- report when the shop isn't detected ----------
  async function copyReport() {
    const all = [...document.querySelectorAll('[class*="cart" i], [class*="buy" i], [aria-label*="buy" i], [title*="buy" i]')].filter(el => !isOurs(el));
    const cut = h => (h || '').replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>').replace(/\s+/g, ' ').slice(0, 3500);
    const li = (openBox(null) || rows.find(isPinned) || {}), liBox = li.box || li.row;
    const hdr = [...document.querySelectorAll('*')].find(el => !el.children.length && /^black market$|^general store$/i.test(txt(el)));
    let sec = hdr; for (let i = 0; i < 3 && sec && sec.parentElement; i++) sec = sec.parentElement;
    const rep = ['TQB ' + VERSION, location.href, 'pill: ' + txt(bar), 'candidates: ' + all.length + ' visible: ' + CTRLS.length,
      'headers: ' + JSON.stringify((HEADERS || []).map(h => Object.keys(h.cols).join(','))),
      'rows: ' + rows.slice(0, 12).map(r => `${r.name}|s=${r.stock}`).join(' ; '),
      'BOX: ' + cut(liBox && (liBox.closest('li') || liBox).outerHTML),
      'sample: ' + all.slice(0, 4).map(el => el.tagName + '.' + clsOf(el) + ' w' + el.offsetWidth).join(' | '),
      'SECTION: ' + cut(sec && sec.outerHTML)].join('\n');
    try { await navigator.clipboard.writeText(rep); msg('Report copied – paste it to Claude'); }
    catch (e) { const ta = document.createElement('textarea'); ta.value = rep; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); msg('Report copied – paste it to Claude'); } catch (e2) { msg('Copy failed'); } ta.remove(); }
  }

  // ---------- slim bar (draggable) ----------
  const css = `
  [data-tqb-sec]{cursor:pointer}
  .tqb-up{margin-left:10px;width:34px;height:28px;border-radius:8px;border:1px solid #3c6b47;background:#17201a;color:#8fd19e;font-size:13px;vertical-align:middle;cursor:pointer}
  [data-tqb-sec]::after{content:'  ▾ tap to minimize';font-size:11px;font-weight:400;opacity:.6}
  [data-tqb-sec][data-tqb-min]::after{content:'  ▸ minimized – tap to show';color:#8fd19e;opacity:.9}
  #tqb{position:fixed;right:8px;z-index:9990;background:#1f2a22;border:1px solid #3c6b47;border-radius:24px;color:#e6e6e6;font:12px/1.2 system-ui,-apple-system,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5);padding:4px;display:flex;gap:4px;align-items:center;touch-action:none;max-width:calc(100vw - 16px)}
  #tqb *{box-sizing:border-box}
  #tqb .grip{width:12px;align-self:stretch;display:flex;align-items:center;justify-content:center;color:#5d8a68;cursor:grab;font-size:13px}
  #tqb .info{min-width:0;max-width:130px;display:flex;flex-direction:column;justify-content:center;border:none;background:transparent;color:inherit;text-align:left;padding:0 2px;font:inherit}
  #tqb .nm{font-weight:800;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #tqb .sub{font-size:10px;color:#a8c4ae;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #tqb button{font-family:inherit}
  #tqb .buy{min-width:64px;height:38px;padding:0 10px;border:none;border-radius:19px;background:#3fa45a;color:#0d1a10;font-size:14px;font-weight:800}
  #tqb .buy:disabled{background:#2f4a36;color:#7c9a84}
  #tqb .buy.done{background:#17201a;color:#8fd19e;box-shadow:inset 0 0 0 1px #3c6b47}
  #tqb .sm{width:38px;height:38px;border-radius:19px;border:1px solid #3c6b47;background:#17201a;color:#cfe8d5;font-size:15px}
  #tqb .fly{border-color:#3d5c80;background:#1e2a38;color:#cfe2ff}
  #tqb.flash{animation:tqbflash .35s 6 alternate}
  @keyframes tqbflash{from{background:#1f2a22}to{background:#5fd47a}}
  `;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  let lastMsg = '', msgTimer = null;
  function msg(m) { lastMsg = m; clearTimeout(msgTimer); msgTimer = setTimeout(() => { lastMsg = ''; render(); }, 5000); render(); }

  function buildBar() {
    bar = document.createElement('div');
    bar.id = 'tqb';
    bar.innerHTML = `
      <div class="grip" aria-hidden="true">⋮</div>
      <button class="info" data-a="info" aria-label="Status"><span class="nm">–</span><span class="sub"></span></button>
      <button class="buy" data-a="fill">Wait</button>
      <button class="sm fly" data-a="fly" aria-label="Fly back to Torn">✈</button>`;
    document.body.appendChild(bar);
    bar.style.bottom = (store.bottom != null ? store.bottom : (window.flutter_inappwebview ? 140 : 10)) + 'px';
    bar.addEventListener('click', e => {
      const t = e.target.closest('[data-a]'); if (!t || dragMoved) return;
      const a = t.dataset.a;
      if (a === 'fill') fillMax();
      else if (a === 'fly') flyBack();
      else if (a === 'info' && (failed || !rows.length)) copyReport();
      unlockAudio();                                              // last: the box comes first
    });
    // drag by the ⋮ grip
    const grip = bar.querySelector('.grip');
    let drag = null, dragMoved = false;
    grip.addEventListener('pointerdown', e => { drag = { y: e.clientY, b: parseInt(bar.style.bottom, 10) || 0 }; dragMoved = false; grip.setPointerCapture && grip.setPointerCapture(e.pointerId); });
    grip.addEventListener('pointermove', e => {
      if (!drag) return; e.preventDefault();
      const nb = Math.max(0, Math.min(window.innerHeight - 70, drag.b + (drag.y - e.clientY)));
      if (Math.abs(nb - drag.b) > 3) dragMoved = true;
      bar.style.bottom = nb + 'px';
    });
    const end = () => { if (!drag) return; drag = null; store.bottom = parseInt(bar.style.bottom, 10) || 0; save(); pad(); setTimeout(() => { dragMoved = false; }, 50); };
    grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
  }

  function render() {
    const shop = rows.length > 0;
    if (!shop && !(atShop() && /general store|black market|arms dealer/i.test(rootText().slice(0, 20000)))) {
      if (bar) { bar.style.display = 'none'; pad(); }
      return;
    }
    if (!bar) buildBar();
    bar.style.display = '';
    bar.querySelectorAll('.buy,.fly').forEach(b => { b.style.display = shop ? '' : 'none'; });
    if (!shop) {
      bar.querySelector('.nm').textContent = `Shop not detected (${VERSION})`;
      bar.querySelector('.sub').textContent = lastMsg || 'Tap here to copy a report for Claude';
      return;
    }
    const t = currentTarget();
    const b = bar.querySelector('.buy');
    const ready = !!t && (t.fromBox || t.stock > 0), full = ready && t.qty > 0;
    bar.dataset.target = ready ? t.name : '';
    bar.querySelector('.nm').textContent = t ? (isPinned(t) ? '★ ' : '') + t.name : 'Looking for Xanax…';
    bar.querySelector('.sub').textContent = lastMsg || (!t ? VERSION : full ? `Qty ${t.qty} ✓ press BUY`
      : t.fromBox ? 'Box open' : t.stock > 0 ? `Stock ${t.stock.toLocaleString()}` : `0 stock · waiting · ${VERSION}`);
    b.disabled = !ready;
    b.classList.toggle('done', full);
    b.textContent = !ready ? 'Wait' : full ? 'Filled ✓' : 'Fill ' + (t.name.length > 10 ? t.name.slice(0, 9) + '…' : t.name);
    pad();
  }

  // keep the page scrollable past the pill, so it never covers the last items (e.g. Xanax)
  function pad() {
    if (!bar || bar.style.display === 'none') { document.body.style.removeProperty('padding-bottom'); return; }
    const need = bar.offsetHeight + (parseInt(bar.style.bottom, 10) || 0) + 24;
    document.body.style.setProperty('padding-bottom', need + 'px', 'important');
  }

  // ---------- watch the page (reads only, never sends anything) ----------
  function scan() {
    setTimeout(watchRestock, 0);
    // un-hide our own hiding first, read the whole shop, then hide again – all before the screen repaints
    ROOT().querySelectorAll('[data-tqb-hid]').forEach(el => setHidden(el, false));
    CTRLS = atShop() ? buyControls() : [];
    HEADERS = null;                 // read lazily, only if needed
    rows = findRows();
    if (rows.length) arrange();
    render();
  }
  // Re-apply right away (before the screen paints) when Torn redraws the shop,
  // so Xanax never jumps back down, also while the box is being filled.
  let lastScan = 0, timer = null;
  new MutationObserver(muts => {
    if (muts.every(m => isOurs(m.target))) return;
    const root = document.getElementById('travel-root');
    if (root && muts.every(m => !root.contains(m.target) && !(m.target.contains && m.target.contains(root)))) return;
    const now = performance.now();
    if (now - lastScan > 50) { lastScan = now; scan(); }
    else if (!timer) timer = setTimeout(() => { timer = null; lastScan = performance.now(); scan(); }, 50);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  scan();
})();
