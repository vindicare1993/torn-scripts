// ==UserScript==
// @name         Bazaar Auto Price (Fixed)
// @namespace    ts.bazaar-auto-price
// @version      1.1.0
// @description  Tap an empty price box on your bazaar "Add items" page or the Item Market "Add listing" page and it fills in the lowest current price minus your undercut. Uses the Torn API v2 item market and TornW3B bazaar listings. Works on PC (Tampermonkey) and Torn PDA.
// @match        https://www.torn.com/bazaar.php*
// @match        https://www.torn.com/page.php?sid=ItemMarket*
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @connect      api.torn.com
// @connect      weav3r.dev
// @updateURL    https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/bazaar-auto-price.user.js
// @downloadURL  https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/bazaar-auto-price.user.js
// ==/UserScript==

/*
 * HOW IT WORKS
 * - Add items page (bazaar.php#/add): tap an EMPTY price box. It fills in the lowest current price minus your
 *   undercut and, if switched on, the max quantity. Nothing is submitted: you still press Torn's own Add button.
 * - Item Market "Add listing" page: tap an EMPTY price box and it fills in the lowest Item Market price minus
 *   your undercut. Quantity is left to you (use Torn's max arrow). You still list the items yourself.
 * - Manage page (bazaar.php#/manage): off by default. Switch it on in settings to re-price an item when you tap
 *   its price box, then press Torn's own Update button.
 * - Settings live in a small "Auto Price" bar at the top of the bazaar page (no floating icon).
 *
 * WHERE PRICES COME FROM
 * - Torn API v2 item market listings (Torn caches these for up to 1 hour).
 * - Other players' bazaar listings from TornW3B (weav3r.dev), because Torn's API no longer shows them.
 *   Your API key is only ever sent to api.torn.com, never to weav3r.dev.
 *
 * API KEY
 * - Torn PDA fills it in automatically. On PC, paste a key in the bar's settings (Public access is enough).
 */

(function () {
  'use strict';

  if (window.__tbapLoaded) return;
  window.__tbapLoaded = true;

  const VERSION = '1.1.0';
  const PDA_KEY = '###PDA-APIKEY###';
  const HAS_PDA_KEY = /^[A-Za-z0-9]{16}$/.test(PDA_KEY);
  const PAGE = /\/bazaar\.php$/i.test(window.location.pathname)
    ? 'bazaar'
    : /^itemmarket$/i.test(new URLSearchParams(window.location.search).get('sid') || '')
      ? 'im'
      : 'other';
  if (PAGE === 'other') return;

  const CACHE_MS = 3 * 60 * 1000; // reuse fetched prices for 3 minutes
  const BAZAAR_MAX_AGE_S = 3 * 60 * 60; // ignore bazaar listings nobody has checked for 3 hours
  const ITEM_NAMES_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  const GESTURE_WINDOW_MS = 1500;
  const ROW_SEL =
    'li, [data-testid^="item-"], [data-testid="sortable-item"], [class*="item___"], [class*="row___"], [class*="itemRow"]';
  const OUTLINE = { loading: '#4a90d9', ok: '#43a047', warn: '#f0a020', error: '#e53935' };

  const DEFAULTS = {
    enabled: true,
    undercut: 1,
    undercutMode: '$', // '$' or '%'
    source: 'both', // bazaar pages: 'both' | 'market' | 'bazaar'
    imSource: 'market', // Item Market page: same choices
    guardPct: 50, // skip listings priced under this % of market value (0 = off)
    fillQty: true,
    managePage: false,
    toasts: true,
    open: false,
  };

  // ---------------------------------------------------------------- storage

  const PREFIX = 'tbap_';

  function storeGet(name, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(PREFIX + name, undefined);
        if (v !== undefined && v !== null) return v;
      }
    } catch (e) {
      /* fall back to localStorage */
    }
    try {
      const raw = window.localStorage.getItem(PREFIX + name);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function storeSet(name, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(PREFIX + name, value);
        return;
      }
    } catch (e) {
      /* fall back to localStorage */
    }
    try {
      window.localStorage.setItem(PREFIX + name, JSON.stringify(value));
    } catch (e) {
      /* storage full or blocked */
    }
  }

  const S = Object.assign({}, DEFAULTS, storeGet('settings', {}) || {});

  function sanitizeSettings() {
    S.enabled = S.enabled !== false;
    S.undercut = Math.max(0, Number(S.undercut) || 0);
    S.undercutMode = S.undercutMode === '%' ? '%' : '$';
    S.source = ['both', 'market', 'bazaar'].indexOf(S.source) >= 0 ? S.source : 'both';
    S.imSource = ['both', 'market', 'bazaar'].indexOf(S.imSource) >= 0 ? S.imSource : 'market';
    S.guardPct = Math.min(100, Math.max(0, Math.round(Number(S.guardPct) || 0)));
    S.fillQty = S.fillQty !== false;
    S.managePage = S.managePage === true;
    S.toasts = S.toasts !== false;
    S.open = S.open === true;
  }
  sanitizeSettings();

  function saveSettings() {
    storeSet('settings', S);
  }

  function getKey() {
    return HAS_PDA_KEY ? PDA_KEY : String(storeGet('apikey', '') || '').trim();
  }

  // Where prices come from on this page.
  function activeSource() {
    return PAGE === 'im' ? S.imSource : S.source;
  }

  // ---------------------------------------------------------------- errors & formatting

  class TbapError extends Error {
    constructor(message, kind) {
      super(message);
      this.kind = kind || 'error'; // 'error' | 'warn' | 'nokey' | 'dom'
    }
  }

  function money(n) {
    return '$' + Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  function age(epochSeconds) {
    if (!epochSeconds) return '';
    const minutes = Math.max(0, Math.floor((Date.now() / 1000 - epochSeconds) / 60));
    if (minutes < 1) return 'just now';
    if (minutes < 90) return minutes + 'm old';
    return Math.round(minutes / 60) + 'h old';
  }

  // ---------------------------------------------------------------- network

  // crossOrigin: the site may not allow normal browser requests, so use Torn PDA's or Tampermonkey's request helper.
  function httpGetJSON(url, opts) {
    const crossOrigin = !!(opts && opts.crossOrigin);
    const timeout = 15000;
    return new Promise((resolve, reject) => {
      const finish = (status, text) => {
        if (status && (status < 200 || status >= 300)) {
          reject(new TbapError('HTTP ' + status));
          return;
        }
        try {
          resolve(JSON.parse(text));
        } catch (e) {
          reject(new TbapError('Bad response from ' + new URL(url).hostname));
        }
      };

      if (crossOrigin && typeof PDA_httpGet === 'function') {
        Promise.resolve(PDA_httpGet(url, {}))
          .then((r) => finish(r && Number(r.status), r && r.responseText))
          .catch(() => reject(new TbapError('Network error')));
        return;
      }

      if (crossOrigin && typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method: 'GET',
          url,
          timeout,
          onload: (r) => finish(r.status, r.responseText),
          onerror: () => reject(new TbapError('Network error')),
          ontimeout: () => reject(new TbapError('Timed out')),
        });
        return;
      }

      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = setTimeout(() => ctrl && ctrl.abort(), timeout);
      window
        .fetch(url, ctrl ? { signal: ctrl.signal } : undefined)
        .then((r) => r.text().then((text) => finish(r.status, text)))
        .catch((err) => reject(new TbapError(err && err.name === 'AbortError' ? 'Timed out' : 'Network error')))
        .then(() => clearTimeout(timer));
    });
  }

  const API_ERRORS = {
    0: 'Torn API error, try again',
    1: 'API key is empty',
    2: 'API key is wrong, check it in Auto Price settings',
    5: 'Too many API calls, wait a minute',
    8: 'Your IP is temporarily blocked by the Torn API',
    9: 'Torn API is temporarily disabled',
    10: 'API key owner is in federal jail',
    13: 'API key is disabled (owner inactive)',
    14: 'Daily API read limit reached',
    16: 'API key access level is too low (Public is enough)',
    17: 'Torn API backend error, try again',
    18: 'API key is paused',
  };

  async function tornApi(path, params) {
    const key = getKey();
    if (!key) throw new TbapError('Add your Torn API key in Auto Price settings (Public access is enough).', 'nokey');
    const qs = new URLSearchParams(Object.assign({}, params || {}, { comment: 'BazaarAutoPrice', key: key }));
    const data = await httpGetJSON('https://api.torn.com/v2/' + path + '?' + qs.toString());
    if (data && data.error) {
      const code = Number(data.error.code);
      const kind = code === 1 || code === 2 || code === 16 ? 'nokey' : 'error';
      throw new TbapError(API_ERRORS[code] || 'Torn API: ' + (data.error.error || 'unknown error'), kind);
    }
    return data;
  }

  let myIdPromise = null;
  function getMyId() {
    if (myIdPromise) return myIdPromise;
    const tail = getKey().slice(-4);
    const cached = storeGet('me', null);
    if (cached && cached.tail === tail && cached.id) {
      myIdPromise = Promise.resolve(Number(cached.id));
      return myIdPromise;
    }
    myIdPromise = tornApi('user/basic').then(
      (d) => {
        const id = Number(d && d.profile && d.profile.id) || 0;
        if (id) storeSet('me', { tail: tail, id: id });
        return id;
      },
      (e) => {
        myIdPromise = null;
        throw e;
      }
    );
    return myIdPromise;
  }

  let namesPromise = null;
  function getItemNameMap() {
    if (namesPromise) return namesPromise;
    const cached = storeGet('itemnames', null);
    if (cached && cached.map && Date.now() - (cached.t || 0) < ITEM_NAMES_MAX_AGE_MS) {
      namesPromise = Promise.resolve(cached.map);
      return namesPromise;
    }
    namesPromise = tornApi('torn/items').then(
      (data) => {
        const raw = data && data.items;
        const list = Array.isArray(raw)
          ? raw
          : Object.keys(raw || {}).map((id) => Object.assign({ id: Number(id) }, raw[id]));
        const map = {};
        list.forEach((it) => {
          if (it && it.name && Number(it.id)) map[String(it.name).toLowerCase()] = Number(it.id);
        });
        if (!Object.keys(map).length) throw new TbapError('Could not load the item list');
        storeSet('itemnames', { t: Date.now(), map: map });
        return map;
      },
      (e) => {
        namesPromise = null;
        throw e;
      }
    );
    return namesPromise;
  }

  async function fetchItemMarket(itemId) {
    const data = await tornApi('market/' + itemId + '/itemmarket');
    const im = data && data.itemmarket;
    if (!im || typeof im !== 'object') throw new TbapError('No Item Market data for this item');
    const listings = Array.isArray(im.listings) ? im.listings : [];
    return {
      name: im.item && im.item.name ? String(im.item.name) : '',
      value: Number(im.item && im.item.average_price) || 0,
      prices: listings
        .map((l) => Number(l && l.price))
        .filter((p) => isFinite(p) && p > 0)
        .sort((a, b) => a - b),
      at: Number(im.cache_timestamp) || 0,
    };
  }

  async function fetchBazaars(itemId) {
    const results = await Promise.all([
      httpGetJSON('https://weav3r.dev/api/marketplace/' + itemId + '?limit=100', { crossOrigin: true }),
      getMyId().catch(() => 0),
    ]);
    const data = results[0];
    const myId = results[1];
    const now = Date.now() / 1000;
    const rows = (data && Array.isArray(data.listings) ? data.listings : [])
      .map((l) => ({
        price: Number(l && l.price),
        qty: Number(l && l.quantity),
        player: Number(l && l.player_id),
        at: Number(l && (l.last_checked || l.content_updated)) || 0,
      }))
      .filter((l) => isFinite(l.price) && l.price > 0 && l.qty > 0)
      .filter((l) => !myId || l.player !== myId) // don't undercut your own bazaar
      .filter((l) => !l.at || now - l.at <= BAZAAR_MAX_AGE_S)
      .sort((a, b) => a.price - b.price);
    return {
      name: data && data.item_name ? String(data.item_name) : '',
      value: Number(data && data.market_price) || 0,
      rows: rows,
    };
  }

  const priceCache = new Map();
  const inflight = new Map();

  function getPriceInfo(itemId) {
    if (!getKey()) {
      return Promise.reject(
        new TbapError('Add your Torn API key in Auto Price settings (Public access is enough).', 'nokey')
      );
    }
    const useBazaar = activeSource() !== 'market';
    const cacheKey = itemId + (useBazaar ? ':b' : ':m');
    const hit = priceCache.get(cacheKey);
    if (hit && Date.now() - hit.t < CACHE_MS) return Promise.resolve(hit.v);
    if (inflight.has(cacheKey)) return inflight.get(cacheKey);

    const p = Promise.all([
      fetchItemMarket(itemId).then(
        (v) => ({ ok: true, v: v }),
        (e) => ({ ok: false, e: e })
      ),
      useBazaar
        ? fetchBazaars(itemId).then(
            (v) => ({ ok: true, v: v }),
            (e) => ({ ok: false, e: e })
          )
        : Promise.resolve({ ok: true, v: null }),
    ]).then((res) => {
      const im = res[0].ok ? res[0].v : null;
      const bz = res[1].ok ? res[1].v : null;
      if (!res[0].ok && res[0].e && res[0].e.kind === 'nokey') throw res[0].e;
      if (!im && !bz) throw res[0].e || res[1].e || new TbapError('Could not load prices');
      const info = {
        itemId: itemId,
        name: (im && im.name) || (bz && bz.name) || '',
        value: (im && im.value) || (bz && bz.value) || 0,
        imPrices: im ? im.prices : null,
        imAt: im ? im.at : 0,
        imError: res[0].ok ? '' : (res[0].e && res[0].e.message) || 'failed',
        bzRows: bz ? bz.rows : null,
        bzError: useBazaar && !res[1].ok ? (res[1].e && res[1].e.message) || 'failed' : '',
      };
      priceCache.set(cacheKey, { t: Date.now(), v: info });
      return info;
    });
    inflight.set(cacheKey, p);
    const clear = () => inflight.delete(cacheKey);
    p.then(clear, clear);
    return p;
  }

  // Works out the price from fetched data using the current settings (so changing settings needs no new fetch).
  function computePrice(info) {
    const source = activeSource();
    const floor = S.guardPct > 0 && info.value > 0 ? info.value * (S.guardPct / 100) : 0;
    const pick = (prices) => {
      if (!prices) return { low: null, skipped: 0 };
      const ok = prices.filter((p) => p >= floor);
      return { low: ok.length ? ok[0] : null, skipped: prices.length - ok.length };
    };
    const im = pick(info.imPrices);
    const bz = pick(info.bzRows ? info.bzRows.map((r) => r.price) : null);
    const bzRow = bz.low !== null ? info.bzRows.find((r) => r.price === bz.low) : null;

    let candidates = [];
    if (source !== 'bazaar' && im.low !== null) candidates.push({ base: im.low, from: 'market' });
    if (source !== 'market' && bz.low !== null) candidates.push({ base: bz.low, from: 'bazaar' });
    let fellBack = false;
    if (!candidates.length) {
      fellBack = true;
      if (im.low !== null) candidates.push({ base: im.low, from: 'market' });
      else if (bz.low !== null) candidates.push({ base: bz.low, from: 'bazaar' });
      else if (info.value > 0) candidates.push({ base: info.value, from: 'value' });
    }
    if (!candidates.length) throw new TbapError('No listings or market value found for this item', 'warn');
    candidates = candidates.sort((a, b) => a.base - b.base);
    const best = candidates[0];

    const u = Math.max(0, Number(S.undercut) || 0);
    let price =
      S.undercutMode === '%' ? Math.floor(best.base * (1 - Math.min(u, 99) / 100)) : Math.round(best.base - u);
    if (u > 0 && price >= best.base) price = best.base - 1;
    price = Math.max(1, Math.floor(price));

    const warns = [];
    const skipped = im.skipped + bz.skipped;
    if (best.from === 'value') warns.push('no listings found, used market value');
    else if (fellBack && source === 'bazaar') warns.push('no bazaar listings, used Item Market');
    else if (fellBack && source === 'market') warns.push('no Item Market listings, used bazaars');
    if (skipped) warns.push('skipped ' + skipped + ' listing' + (skipped > 1 ? 's' : '') + ' under ' + S.guardPct + '% of value');
    if (info.imError && source !== 'bazaar') warns.push('Item Market: ' + info.imError);

    const notes = [];
    if (info.bzError && source === 'both') notes.push('bazaar data unavailable');

    return {
      price: price,
      base: best.base,
      from: best.from,
      imLow: im.low,
      bzLow: bz.low,
      bzAt: bzRow ? bzRow.at : 0,
      warn: warns.join('; '),
      note: notes.join('; '),
    };
  }

  // ---------------------------------------------------------------- page helpers

  // 'add' / 'manage' on the bazaar, 'imadd' on the Item Market's Add listing page, else 'other'.
  function currentRoute() {
    const hash = (window.location.hash || '').toLowerCase();
    if (PAGE === 'im') {
      if (hash.indexOf('addlisting') >= 0) return 'imadd';
      const root = pageRoot() || document;
      return root.querySelector('[class*="priceInputWrapper"] input') ? 'imadd' : 'other';
    }
    const h = hash.replace(/^#\/?/, '').split(/[/?&]/)[0];
    if (h === 'add' || h === 'manage') return h;
    return 'other';
  }

  function pageRoot() {
    if (PAGE === 'im') return document.getElementById('item-market-root');
    return document.getElementById('bazaarRoot') || document.querySelector('.bazaar-main-wrap');
  }

  // The script only runs on bazaar.php, so anything outside chat, the sidebar and the header counts.
  function inBazaarArea(el) {
    return !el.closest(
      '#chatRoot, [id*="chat"], [class*="chat-"], #sidebarroot, #sidebar, header, #header-root, #topRoot, .header-wrapper-top'
    );
  }

  function classOf(el) {
    const c = el && el.getAttribute ? el.getAttribute('class') : '';
    return c ? c.toLowerCase() : '';
  }

  function classifyInput(input) {
    if (!input || input.tagName !== 'INPUT') return null;
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    if (type !== 'text' && type !== 'number' && type !== 'tel') return null;
    if (input.closest('#tbap-bar')) return null;
    if (!inBazaarArea(input)) return null;

    const hint = [
      input.getAttribute('placeholder'),
      input.getAttribute('aria-label'),
      input.getAttribute('name'),
      input.id,
      input.getAttribute('data-testid'),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (/\b(qty|quantity|amount)\b/.test(hint)) return 'qty';
    if (/price|cost/.test(hint)) return 'price';

    let el = input.parentElement;
    for (let i = 0; el && i < 6; i++, el = el.parentElement) {
      const c = classOf(el);
      if (c) {
        const isPrice = /price/.test(c);
        const isQty = /amount|quantity|qty/.test(c);
        if (isPrice && !isQty) return 'price';
        if (isQty && !isPrice) return 'qty';
        if (isPrice && isQty) break;
      }
      if (el.matches(ROW_SEL)) break;
    }
    if (!input.classList.contains('input-money')) return null;
    // No label to go on: if the row has two money boxes, the last one is the price (Amount comes before Price).
    const row = input.closest(ROW_SEL);
    const boxes = row
      ? Array.prototype.filter.call(
          row.querySelectorAll('input.input-money'),
          (i) => (i.getAttribute('type') || 'text').toLowerCase() !== 'hidden'
        )
      : [];
    if (boxes.length >= 2) return boxes[boxes.length - 1] === input ? 'price' : 'qty';
    return 'price';
  }

  function idFromNode(node) {
    const s = ['src', 'srcset', 'data-src', 'style']
      .map((a) => node.getAttribute(a))
      .filter(Boolean)
      .join(' ');
    const m = s.match(/\/images\/items\/(\d+)(?=[/._@-])/);
    return m ? Number(m[1]) : 0;
  }

  function itemIdsIn(el) {
    const ids = new Set();
    el.querySelectorAll('img, source, [style*="images/items"]').forEach((n) => {
      const id = idFromNode(n);
      if (id) ids.add(id);
    });
    return ids;
  }

  // True when el holds more than one price box, i.e. it is bigger than a single item's row.
  function holdsSeveralItems(el) {
    let count = 0;
    const list = el.querySelectorAll('input');
    for (let i = 0; i < list.length; i++) {
      if (classifyInput(list[i]) === 'price' && ++count > 1) return true;
    }
    return false;
  }

  // Finds the item row around an input (never looking past that one item) and the item ID from its picture.
  function getRowContext(input) {
    let top = null;
    const stop = pageRoot();
    let el = input.parentElement;
    for (let depth = 0; el && depth < 14; depth++, el = el.parentElement) {
      if (el === document.body || el === stop || holdsSeveralItems(el)) break;
      top = el;
      const ids = itemIdsIn(el);
      if (ids.size > 1) break;
      if (ids.size === 1) {
        const bigger = el.closest(ROW_SEL);
        const useBigger = bigger && bigger !== el && !holdsSeveralItems(bigger) && itemIdsIn(bigger).size === 1;
        return { row: useBigger ? bigger : el, itemId: ids.values().next().value };
      }
    }
    if (!top) return null;
    const marked = input.closest(ROW_SEL);
    return { row: marked && top.contains(marked) ? marked : top, itemId: 0 };
  }

  function cleanName(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .replace(/^item-/i, '')
      .replace(/^[x×]\s?[\d,]+\s+/i, '')
      .replace(/\s*[x×]\s?[\d,]+\s*$/i, '')
      .trim();
  }

  function getItemName(row) {
    const candidates = [];
    const tid = row.matches('[data-testid^="item-"]') ? row : row.querySelector('[data-testid^="item-"]');
    if (tid) candidates.push(tid.getAttribute('data-testid'));
    candidates.push(row.getAttribute('aria-label'));
    const img = row.querySelector('img[alt]');
    if (img) candidates.push(img.getAttribute('alt'));
    const nameEl = row.querySelector('[class*="name___"], [class*="name"], .title-wrap, .t-overflow, [class*="title"]');
    if (nameEl) candidates.push(nameEl.textContent);
    for (let i = 0; i < candidates.length; i++) {
      const n = cleanName(candidates[i]);
      if (n.length >= 2 && !/^\d+$/.test(n)) return n;
    }
    return '';
  }

  function matchName(map, name) {
    const n = name.toLowerCase();
    if (map[n]) return map[n];
    let best = 0;
    let bestLen = 0;
    Object.keys(map).forEach((k) => {
      if (k.length > bestLen && n.indexOf(k) === 0) {
        best = map[k];
        bestLen = k.length;
      }
    });
    return best;
  }

  async function resolveItemId(ctx) {
    if (ctx.itemId) return ctx.itemId;
    const name = getItemName(ctx.row);
    if (!name) throw new TbapError("Couldn't tell which item this is", 'dom');
    const id = matchName(await getItemNameMap(), name);
    if (!id) throw new TbapError("Couldn't match the item \"" + name + '"', 'dom');
    return id;
  }

  function isRankedWarItem(row) {
    return !!row.querySelector(
      '[class*="glow-"], [class*="glow___"], i[class^="bonus-attachment-"], i[class*=" bonus-attachment-"]'
    );
  }

  const QTY_END_RE = /(?:^|\s)[x×]\s?(\d{1,3}(?:,\d{3})+|\d+)\s*$/i; // "Xanax x15"
  const QTY_START_RE = /^[x×]\s?(\d{1,3}(?:,\d{3})+|\d+)(?=\s|$)/i; // "x715 Blood Bag : O-"

  function getMaxQty(row) {
    const scopes = [
      row.querySelector('[class*="name___"], [class*="name"], .title-wrap, [class*="title"]'),
      row,
    ].filter(Boolean);
    for (let s = 0; s < scopes.length; s++) {
      const walker = document.createTreeWalker(scopes[s], NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        if (node.parentElement && node.parentElement.closest('script, style, #tbap-bar')) continue;
        const t = node.nodeValue.replace(/\s+/g, ' ').trim();
        const m = t && (t.match(QTY_START_RE) || t.match(QTY_END_RE));
        if (m) return Number(m[1].replace(/,/g, ''));
      }
      const m2 = (scopes[s].textContent || '').replace(/\s+/g, ' ').match(/(?:qty|quantity)\s*:?\s*([\d,]+)/i);
      if (m2) return Number(m2[1].replace(/,/g, ''));
    }
    const qtyInput = Array.prototype.find.call(row.querySelectorAll('input'), (i) => classifyInput(i) === 'qty');
    const max = qtyInput ? Number(qtyInput.getAttribute('max') || qtyInput.getAttribute('data-max')) : 0;
    return max > 0 ? max : 0;
  }

  const nativeValueSetter = (() => {
    try {
      return Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    } catch (e) {
      return null;
    }
  })();

  function rawSet(input, v) {
    if (nativeValueSetter) nativeValueSetter.call(input, v);
    else input.value = v;
  }

  // Sets a value so both Torn's React pages and its older money boxes notice the change.
  function setInputValue(input, value) {
    const v = String(value);
    rawSet(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: v.slice(-1) || '0' }));
    const group = input.closest('.input-money-group');
    const hidden = group && group.querySelector('input[type="hidden"]');
    if (hidden && hidden !== input && String(hidden.value).replace(/[^\d]/g, '') !== v.replace(/[^\d]/g, '')) {
      rawSet(hidden, v);
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function fillQuantity(row) {
    const inputs = Array.prototype.slice.call(row.querySelectorAll('input'));
    const qtyInput = inputs.find((i) => classifyInput(i) === 'qty');
    if (qtyInput) {
      if (!isEmptyValue(qtyInput.value)) return false;
      const max = getMaxQty(row);
      if (!max) return false;
      setInputValue(qtyInput, max);
      return true;
    }
    // Items you only have one of use a tick box instead of a quantity box.
    const isAnonymous = (box) => {
      for (let el = box; el; el = el.parentElement) {
        const text = ['class', 'aria-label', 'title', 'name', 'id'].map((a) => el.getAttribute(a) || '').join(' ');
        if (/anon/i.test(text)) return true;
        if (el === row) break;
      }
      return false;
    };
    const boxes = inputs.filter(
      (i) => (i.getAttribute('type') || '').toLowerCase() === 'checkbox' && !isAnonymous(i)
    );
    const box =
      boxes.find((b) => b.closest('[class*="choice"], .choice-container, [class*="amount"], [class*="checkbox"]')) ||
      (boxes.length === 1 ? boxes[0] : null);
    if (box && !box.checked && !box.disabled) {
      box.click();
      return true;
    }
    return false;
  }

  function isEmptyValue(v) {
    const s = String(v || '').replace(/[$,\s]/g, '');
    return s === '' || s === '0';
  }

  const outlineTimers = new WeakMap();
  function flash(input, state) {
    clearTimeout(outlineTimers.get(input));
    if (state === 'clear') {
      input.style.outline = '';
      input.style.outlineOffset = '';
      return;
    }
    input.style.outline = '2px solid ' + OUTLINE[state];
    input.style.outlineOffset = '1px';
    if (state !== 'loading') {
      outlineTimers.set(
        input,
        setTimeout(() => {
          input.style.outline = '';
          input.style.outlineOffset = '';
        }, state === 'ok' ? 1500 : 4000)
      );
    }
  }

  // ---------------------------------------------------------------- messages

  let toastTimer = null;
  function pageToast(text, kind) {
    let el = document.getElementById('tbap-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'tbap-toast';
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.className = kind || '';
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.opacity = '0';
    }, 4500);
  }

  function toast(text, kind, force) {
    if (!S.toasts && !force) return;
    try {
      const pda = window.flutter_inappwebview;
      if (pda && typeof pda.callHandler === 'function') {
        const noAnswer = new Promise((resolve) => setTimeout(() => resolve(null), 1200));
        Promise.race([Promise.resolve(pda.callHandler('showToast', { text: text, seconds: 4 })), noAnswer])
          .then((r) => {
            if (!r || r.status !== 'success') pageToast(text, kind);
          })
          .catch(() => pageToast(text, kind));
        return;
      }
    } catch (e) {
      /* use the page toast */
    }
    pageToast(text, kind);
  }

  function setStatus(text, kind) {
    const el = document.querySelector('#tbap-bar .tbap-status');
    if (!el) return;
    el.textContent = text;
    el.className = 'tbap-status' + (kind ? ' ' + kind : '');
  }

  function defaultStatus() {
    if (!getKey()) return setStatus('Add your Torn API key in ⚙ to start (Public access is enough).', 'warn');
    if (!S.enabled) return setStatus('Auto Price is off.', '');
    if (currentRoute() === 'imadd') {
      return setStatus('Tap an empty Price box to fill it. You still list the items yourself.', '');
    }
    if (currentRoute() === 'manage') {
      return setStatus(
        S.managePage
          ? "Tap an item's price box to re-price it, then press Torn's Update button."
          : 'Re-pricing on this page is off. Turn it on in ⚙ if you want it.',
        ''
      );
    }
    return setStatus("Tap an empty price box to fill it. You still press Torn's Add button yourself.", '');
  }

  function reportResult(info, r, oldValue) {
    const name = info.name || 'Item ' + info.itemId;
    const parts = [];
    if (r.imLow !== null) parts.push('Market ' + money(r.imLow) + (info.imAt ? ' (' + age(info.imAt) + ')' : ''));
    if (r.bzLow !== null) parts.push('Bazaar ' + money(r.bzLow) + (r.bzAt ? ' (' + age(r.bzAt) + ')' : ''));
    if (info.value) parts.push('Value ' + money(info.value));
    if (r.note) parts.push(r.note);
    const head = oldValue ? name + ': $' + oldValue.replace(/^\$/, '') + ' → ' + money(r.price) : name + ' → ' + money(r.price);
    setStatus(head + ' · ' + parts.join(' · ') + (r.warn ? ' · ⚠ ' + r.warn : ''), r.warn ? 'warn' : 'ok');

    let src = 'market value';
    if (r.from === 'market') src = 'Item Market ' + money(r.base) + (info.imAt ? ', ' + age(info.imAt) : '');
    if (r.from === 'bazaar') src = 'bazaar ' + money(r.base) + (r.bzAt ? ', ' + age(r.bzAt) : '');
    toast(head + ' (lowest: ' + src + ')' + (r.warn ? ' ⚠ ' + r.warn : ''), r.warn ? 'warn' : '');
  }

  // ---------------------------------------------------------------- main tap handler

  const busy = new WeakSet();
  const repriced = new WeakSet();
  let lastGesture = 0;
  let lastDebug = null;

  function onUserTouch(e) {
    if (!S.enabled) return;
    if (e.type === 'focusin' && Date.now() - lastGesture > GESTURE_WINDOW_MS) return; // ignore focus set by the page itself
    const input = e.target;
    const kind = classifyInput(input);
    if (!kind) return;
    const route = currentRoute();
    if (route !== 'add' && route !== 'manage' && route !== 'imadd') return;

    if (kind === 'qty') {
      if (!isEmptyValue(input.value)) return;
      const ctx = getRowContext(input);
      const max = ctx ? getMaxQty(ctx.row) : 0;
      if (route === 'add' && S.fillQty && max) setInputValue(input, max);
      // Item Market: only when Torn hides its own max arrow. Its Qty box accepts "max" and works out the number.
      if (route === 'imadd' && input.closest('[class*="hideMaxButton"]')) setInputValue(input, 'max');
      return;
    }

    if (busy.has(input)) return;
    if ((route === 'add' || route === 'imadd') && !isEmptyValue(input.value)) return;
    if (route === 'manage' && (!S.managePage || (repriced.has(input) && !isEmptyValue(input.value)))) return;
    priceInput(input, route);
  }

  async function priceInput(input, route) {
    busy.add(input);
    const before = input.value;
    const ctx = getRowContext(input);
    lastDebug = {
      when: new Date().toISOString(),
      route: route,
      error: '',
      html: (ctx ? ctx.row : input.parentElement || input).outerHTML,
    };
    flash(input, 'loading');
    try {
      if (!ctx) throw new TbapError("Couldn't find this item's row", 'dom');
      if (isRankedWarItem(ctx.row)) throw new TbapError('Ranked war item with bonuses, price this one yourself', 'warn');
      const itemId = await resolveItemId(ctx);
      const info = await getPriceInfo(itemId);
      const r = computePrice(info);
      if (!input.isConnected) throw new TbapError('The page changed, tap the price box again', 'warn');
      if (input.value !== before) {
        flash(input, 'clear'); // you typed your own price while it was loading
        return;
      }
      setInputValue(input, r.price);
      if (route === 'manage') repriced.add(input);
      if (route === 'add' && S.fillQty) fillQuantity(ctx.row);
      flash(input, r.warn ? 'warn' : 'ok');
      reportResult(info, r, route === 'manage' ? before : '');
    } catch (err) {
      const msg = (err && err.message) || String(err);
      const kind = err && err.kind === 'warn' ? 'warn' : 'error';
      lastDebug.error = msg;
      flash(input, kind);
      setStatus(msg, kind);
      toast(msg, kind, true);
      if (err && err.kind === 'nokey') {
        S.open = true;
        saveSettings();
        render();
      }
    } finally {
      busy.delete(input);
    }
  }

  // ---------------------------------------------------------------- settings bar

  const CSS = `
#tbap-bar{box-sizing:border-box;margin:0 0 8px;padding:6px 8px;border-radius:5px;background:#f2f2f2;border:1px solid #d6d6d6;color:#333;font:12px/1.4 Arial,Helvetica,sans-serif;text-align:left}
body.dark-mode #tbap-bar{background:#2e2e2e;border-color:#444;color:#ddd}
#tbap-bar *{box-sizing:border-box}
#tbap-bar .tbap-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
#tbap-bar .tbap-title{font-weight:bold}
#tbap-bar button{font:inherit;cursor:pointer;border-radius:4px;border:1px solid #bbb;background:#fff;color:inherit;padding:3px 8px;line-height:1.3;margin:0;height:auto;width:auto}
body.dark-mode #tbap-bar button{background:#3a3a3a;border-color:#555}
#tbap-bar .tbap-switch{min-width:42px;font-weight:bold;color:#fff}
#tbap-bar .tbap-switch.on{background:#43a047;border-color:#2e7d32}
#tbap-bar .tbap-switch.off{background:#9e9e9e;border-color:#757575}
#tbap-bar .tbap-sum{flex:1 1 140px;opacity:.85}
#tbap-bar .tbap-gear{margin-left:auto;font-size:14px;padding:1px 8px}
#tbap-bar .tbap-status{margin-top:4px;font-size:11px;word-break:break-word}
#tbap-bar .tbap-status.ok{color:#2e7d32}
#tbap-bar .tbap-status.warn{color:#a35f00}
#tbap-bar .tbap-status.error{color:#c62828}
body.dark-mode #tbap-bar .tbap-status.ok{color:#81c784}
body.dark-mode #tbap-bar .tbap-status.warn{color:#ffb74d}
body.dark-mode #tbap-bar .tbap-status.error{color:#ef9a9a}
#tbap-bar .tbap-panel{margin-top:6px;padding-top:6px;border-top:1px solid rgba(128,128,128,.35);display:grid;gap:7px}
#tbap-bar label{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0;font-weight:normal}
#tbap-bar input[type=number],#tbap-bar input[type=password],#tbap-bar select,#tbap-bar textarea{font:inherit;padding:3px 5px;border:1px solid #bbb;border-radius:4px;background:#fff;color:#333;height:auto;margin:0}
body.dark-mode #tbap-bar input[type=number],body.dark-mode #tbap-bar input[type=password],body.dark-mode #tbap-bar select,body.dark-mode #tbap-bar textarea{background:#222;color:#ddd;border-color:#555}
#tbap-bar input[type=checkbox]{display:inline-block!important;-webkit-appearance:checkbox!important;appearance:auto!important;width:16px!important;height:16px!important;margin:0!important;opacity:1!important;position:static!important;visibility:visible!important}
#tbap-bar .tbap-num{width:72px}
#tbap-bar .tbap-key{width:180px;max-width:100%}
#tbap-bar .tbap-small{font-size:11px;opacity:.75}
#tbap-bar textarea{width:100%;height:90px;font-size:10px}
#tbap-toast{position:fixed;left:50%;bottom:72px;transform:translateX(-50%);max-width:92%;padding:8px 12px;border-radius:6px;background:rgba(40,40,40,.95);color:#fff;font:13px/1.35 Arial,Helvetica,sans-serif;text-align:center;z-index:2147483647;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.35);transition:opacity .25s;opacity:0}
#tbap-toast.warn{background:rgba(150,95,0,.96)}
#tbap-toast.error{background:rgba(170,30,30,.96)}
`;

  const BAR_HTML = `
<div class="tbap-row">
  <span class="tbap-title">Auto Price</span>
  <button type="button" class="tbap-switch"></button>
  <span class="tbap-sum"></span>
  <button type="button" class="tbap-gear" aria-label="Auto Price settings">⚙</button>
</div>
<div class="tbap-status"></div>
<div class="tbap-panel">
  <label>Undercut by <input type="number" class="tbap-num" data-k="undercut" min="0" step="any">
    <select data-k="undercutMode"><option value="$">$</option><option value="%">%</option></select></label>
  <label>Price from <select class="tbap-source" data-k="source">
    <option value="both">Item Market + bazaars (lowest)</option>
    <option value="market">Item Market only</option>
    <option value="bazaar">Bazaars only</option></select></label>
  <label>Skip listings under <input type="number" class="tbap-num" data-k="guardPct" min="0" max="100" step="1">% of market value <span class="tbap-small">(0 = off)</span></label>
  <label class="tbap-bz-only"><input type="checkbox" data-k="fillQty"> Fill max quantity too</label>
  <label class="tbap-bz-only"><input type="checkbox" data-k="managePage"> Bazaar Manage page: re-price when I tap a price</label>
  <label><input type="checkbox" data-k="toasts"> Show pop-up messages</label>
  <div class="tbap-row">
    <span class="tbap-pda">Using your Torn PDA API key.</span>
    <label class="tbap-pc">API key <input type="password" class="tbap-key" autocomplete="off" spellcheck="false"></label>
    <button type="button" class="tbap-save">Save key</button>
    <button type="button" class="tbap-test">Test key</button>
  </div>
  <div class="tbap-row">
    <button type="button" class="tbap-debug">Copy debug info</button>
    <button type="button" class="tbap-clear">Clear cache</button>
  </div>
  <textarea class="tbap-debugbox" readonly></textarea>
  <div class="tbap-small">v${VERSION} · Works on your bazaar (Add items, Manage) and the Item Market's Add listing page. Item Market prices come from the Torn API and can be up to 1 hour old. Bazaar prices come from TornW3B (weav3r.dev); your key is never sent there.</div>
</div>`;

  function injectStyle() {
    if (document.getElementById('tbap-style')) return;
    const style = document.createElement('style');
    style.id = 'tbap-style';
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function buildBar() {
    const bar = document.createElement('div');
    bar.id = 'tbap-bar';
    bar.innerHTML = BAR_HTML;
    bar.querySelector('.tbap-debugbox').style.display = 'none';
    if (PAGE === 'im') {
      bar.querySelector('.tbap-source').setAttribute('data-k', 'imSource');
      bar.querySelectorAll('.tbap-bz-only').forEach((el) => (el.style.display = 'none'));
    }

    bar.querySelector('.tbap-switch').addEventListener('click', () => {
      S.enabled = !S.enabled;
      saveSettings();
      render();
      defaultStatus();
    });
    bar.querySelector('.tbap-gear').addEventListener('click', () => {
      S.open = !S.open;
      saveSettings();
      render();
    });
    bar.querySelectorAll('[data-k]').forEach((el) => {
      el.addEventListener('change', () => {
        const k = el.getAttribute('data-k');
        if (el.type === 'checkbox') S[k] = el.checked;
        else if (el.type === 'number') S[k] = Number(el.value);
        else S[k] = el.value;
        sanitizeSettings();
        saveSettings();
        render();
        defaultStatus();
      });
    });
    bar.querySelector('.tbap-save').addEventListener('click', () => {
      const input = bar.querySelector('.tbap-key');
      const key = (input.value || '').trim();
      if (!/^[A-Za-z0-9]{16}$/.test(key)) {
        setStatus('That does not look like a Torn API key (it should be 16 letters and numbers).', 'error');
        return;
      }
      storeSet('apikey', key);
      storeSet('me', null);
      myIdPromise = null;
      input.value = '';
      render();
      testKey();
    });
    bar.querySelector('.tbap-test').addEventListener('click', testKey);
    bar.querySelector('.tbap-debug').addEventListener('click', copyDebug);
    bar.querySelector('.tbap-clear').addEventListener('click', () => {
      priceCache.clear();
      storeSet('itemnames', null);
      storeSet('me', null);
      namesPromise = null;
      myIdPromise = null;
      setStatus('Cache cleared.', 'ok');
    });
    return bar;
  }

  function render() {
    const bar = document.getElementById('tbap-bar');
    if (!bar) return;
    const sw = bar.querySelector('.tbap-switch');
    sw.textContent = S.enabled ? 'ON' : 'OFF';
    sw.className = 'tbap-switch ' + (S.enabled ? 'on' : 'off');
    sw.setAttribute('aria-pressed', String(S.enabled));
    const under = S.undercutMode === '%' ? S.undercut + '%' : money(S.undercut);
    const source = activeSource();
    const src = source === 'market' ? 'Item Market' : source === 'bazaar' ? 'bazaars' : 'market + bazaars';
    bar.querySelector('.tbap-sum').textContent = S.enabled ? 'lowest ' + src + ' − ' + under : 'tap OFF to turn it on';
    bar.querySelector('.tbap-panel').style.display = S.open ? '' : 'none';
    bar.querySelector('.tbap-gear').setAttribute('aria-expanded', String(S.open));
    bar.querySelectorAll('[data-k]').forEach((el) => {
      const k = el.getAttribute('data-k');
      if (el.type === 'checkbox') el.checked = !!S[k];
      else if (document.activeElement !== el) el.value = String(S[k]);
    });
    bar.querySelector('.tbap-pda').style.display = HAS_PDA_KEY ? '' : 'none';
    bar.querySelector('.tbap-pc').style.display = HAS_PDA_KEY ? 'none' : '';
    bar.querySelector('.tbap-save').style.display = HAS_PDA_KEY ? 'none' : '';
    bar.querySelector('.tbap-key').placeholder = getKey()
      ? 'Saved ✓ (paste a new key to replace)'
      : '16 characters, Public is enough';
  }

  function testKey() {
    setStatus('Testing API key…', '');
    tornApi('user/basic').then(
      (d) => {
        const p = (d && d.profile) || {};
        setStatus('API key works: ' + (p.name || 'player') + (p.id ? ' [' + p.id + ']' : '') + '.', 'ok');
      },
      (e) => setStatus((e && e.message) || 'API key test failed', 'error')
    );
  }

  function copyDebug() {
    const key = getKey();
    let html = lastDebug ? lastDebug.html : '(tap a price box first)';
    if (key) html = html.split(key).join('[key]');
    const text = [
      'Bazaar Auto Price v' + VERSION + ' debug',
      'Page: ' + PAGE + ' | Route: ' + currentRoute() + ' | Hash: ' + window.location.hash,
      'PDA: ' + (HAS_PDA_KEY ? 'yes' : 'no') + ' | Width: ' + window.innerWidth,
      'Last tap: ' + (lastDebug ? lastDebug.when + ' (' + lastDebug.route + ')' : 'none'),
      'Last error: ' + ((lastDebug && lastDebug.error) || 'none'),
      'Settings: ' + JSON.stringify(Object.assign({}, S, { open: undefined })),
      'Row HTML:',
      html.slice(0, 4000),
    ].join('\n');

    const box = document.querySelector('#tbap-bar .tbap-debugbox');
    const copied = () => setStatus('Debug info copied. Paste it to whoever is fixing the script.', 'ok');
    const showBox = () => {
      if (box) {
        box.value = text;
        box.style.display = '';
        box.focus();
        box.select();
      }
      setStatus("Couldn't copy automatically. Long-press the box below and copy it.", 'warn');
    };
    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(text);
        copied();
        return;
      }
    } catch (e) {
      /* try the next way */
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(copied, showBox);
    } else {
      showBox();
    }
  }

  let lastRoute = '';
  function ensureBar() {
    const route = currentRoute();
    let bar = document.getElementById('tbap-bar');
    const show = route === 'add' || route === 'manage' || route === 'imadd';
    if (!show) {
      if (bar) bar.style.display = 'none';
      lastRoute = route;
      return;
    }
    const anchor = pageRoot();
    if (!anchor || !anchor.parentElement) return;
    if (!bar) {
      bar = buildBar();
      if (!getKey()) S.open = true;
    }
    if (bar.parentElement !== anchor.parentElement || bar.nextElementSibling !== anchor) {
      anchor.parentElement.insertBefore(bar, anchor);
    }
    if (bar.style.display === 'none' || route !== lastRoute) {
      bar.style.display = '';
      render();
      defaultStatus();
    }
    lastRoute = route;
  }

  function init() {
    injectStyle();
    ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach((t) =>
      document.addEventListener(t, () => (lastGesture = Date.now()), true)
    );
    document.addEventListener('focusin', onUserTouch, true);
    document.addEventListener('click', onUserTouch, true);
    window.addEventListener('hashchange', ensureBar);
    ensureBar();
    setInterval(ensureBar, 1500);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
