// ==UserScript==
// @name         Torn Stock Seller
// @namespace    ts.stock-seller
// @version      2.2.0
// @description  Adds two boxes inside each stock's panel: "Sell to get" (type 50m → fills SELL with the shares you need, 0.1% fee included) and "Buy with" (type 20m or all → fills BUY with what that cash buys). You press SELL/BUY. PC (Tampermonkey) + Torn PDA. No API key.
// @match        https://www.torn.com/page.php?sid=stocks*
// @grant        none
// @run-at       document-end
// @noframes
// @updateURL    https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/stock-seller.user.js
// @downloadURL  https://raw.githubusercontent.com/vindicare1993/torn-scripts/main/stock-seller.user.js
// ==/UserScript==

/*
 * Open a stock (tap its row) → two boxes appear at the top of its panel:
 *   Sell to get: type 50m / 1.2b / 750k → the SELL box gets the shares you need (0.1% fee included).
 *                It first takes off the cash you already have on hand, so it only sells what's missing.
 *   Buy with:    type 20m, or "all" for all your cash on hand → the BUY box gets what that cash buys
 *                (handy for hiding cash in stocks before you fly).
 * Press SELL / BUY and confirm yourself. If the price moves while you wait, the numbers update.
 * Amounts stay while you switch stocks. It never presses SELL or BUY for you.
 */

(function () {
  'use strict';
  if (window.__tornStockSeller2) return;
  window.__tornStockSeller2 = true;

  const SELL_FEE = 0.001; // Torn keeps 0.1% of every sale
  const AMOUNT_KEY = 'tornStockSeller.amount';
  const PANEL_SEL = '#panel-ownedTab, [class*="stockDropdown___"]';
  const ROW_SEL = 'ul[class*="stock___"]';

  // Benefit block sizes (Torn wiki) — only used for the "breaks your block" warning. [shares, type]
  const BENEFIT = {
    ASS: [1000000, 'active'], BAG: [3000000, 'active'], CNC: [7500000, 'active'], EWM: [1000000, 'active'],
    ELT: [5000000, 'passive'], EVL: [100000, 'active'], FHG: [2000000, 'active'], GRN: [500000, 'active'],
    CBD: [350000, 'active'], HRG: [10000000, 'active'], IIL: [1000000, 'passive'], IOU: [3000000, 'active'],
    IST: [100000, 'passive'], LAG: [750000, 'active'], LOS: [7500000, 'passive'], LSC: [500000, 'active'],
    MCS: [350000, 'active'], MSG: [300000, 'passive'], MUN: [5000000, 'active'], PRN: [1000000, 'active'],
    PTS: [10000000, 'active'], SYM: [500000, 'active'], SYS: [3000000, 'passive'], TCP: [1000000, 'passive'],
    TMI: [6000000, 'active'], TGP: [2500000, 'passive'], TCT: [100000, 'active'], TSB: [3000000, 'active'],
    TCC: [7500000, 'active'], THS: [150000, 'active'], TCI: [1500000, 'passive'], TCM: [1000000, 'passive'],
    WSU: [1000000, 'passive'], WLT: [9000000, 'passive'], YAZ: [1000000, 'passive'],
  };

  const amounts = { sell: '', buy: '' };
  const filledFor = {}; // "sell:rowId" -> amount already filled (so reopening after a trade doesn't refill)
  const WALLET_KEY = 'tornStockSeller.countWallet';
  let countWallet = true; // "Sell to get" subtracts the cash you already have (no overselling)
  try { countWallet = localStorage.getItem(WALLET_KEY) !== '0'; } catch (e) { /* ignore */ }
  try {
    amounts.sell = sessionStorage.getItem(AMOUNT_KEY + '.sell') || '';
    amounts.buy = sessionStorage.getItem(AMOUNT_KEY + '.buy') || '';
  } catch (e) { /* ignore */ }

  /* ───────── helpers ───────── */
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const visible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const digitsOf = (v) => String(v == null ? '' : v).replace(/[^0-9]/g, '');
  const fmtInt = (n) => Math.round(n).toLocaleString('en-US');
  const fmtMoney = (n) => '$' + fmtInt(n);

  /** "50m" → 50000000, "1.2b", "750k", "12,345,678", "1,5m" */
  function parseCash(input) {
    let s = String(input == null ? '' : input).trim().toLowerCase().replace(/[\s$_]/g, '');
    if (!s) return NaN;
    if (/^\d+,\d{1,2}(k|m|mil|b|bil|t)?$/.test(s)) s = s.replace(',', '.');
    s = s.replace(/,/g, '');
    const m = s.match(/^(\d+(?:\.\d+)?|\.\d+)(k|m|mil|b|bil|t)?$/);
    if (!m) return NaN;
    return Math.round(parseFloat(m[1]) * ({ k: 1e3, m: 1e6, mil: 1e6, b: 1e9, bil: 1e9, t: 1e12 }[m[2]] || 1));
  }
  /** Cash you receive for `shares` after the 0.1% fee (rounded the safe way). */
  function netFor(shares, price) {
    const gross = Math.floor(shares * price);
    return gross - Math.ceil(gross * SELL_FEE);
  }
  /** Fewest shares that give at least `target` after the fee. */
  function sharesFor(target, price) {
    let n = Math.max(1, Math.ceil(target / (price * (1 - SELL_FEE))));
    while (n > 1 && netFor(n - 1, price) >= target) n--;
    while (netFor(n, price) < target) n++;
    return n;
  }
  /** Blocks held; active blocks stack, each costing double the last. */
  function blockInfo(shares, req, type) {
    if (!(req > 0) || shares < req) return { blocks: 0, free: shares };
    if (type === 'passive') return { blocks: 1, free: shares - req };
    let k = Math.floor(Math.log2(shares / req + 1));
    while (k > 0 && req * (Math.pow(2, k) - 1) > shares) k--;
    while (req * (Math.pow(2, k + 1) - 1) <= shares) k++;
    return { blocks: k, free: shares - req * (Math.pow(2, k) - 1) };
  }

  /* ───────── reading Torn's page ───────── */
  function allRows() {
    const r = $$('#stockmarketroot ' + ROW_SEL);
    return r.length ? r : $$(ROW_SEL);
  }
  let lastRow = null; // the stock row you last tapped (opens its panel)
  /** The stock row a panel belongs to. */
  function rowFor(panel) {
    const inside = panel.closest(ROW_SEL);
    if (inside) return inside;
    if (lastRow && lastRow.isConnected && (lastRow.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING)) return lastRow;
    let found = null;
    for (const r of allRows()) {
      if (r === panel || r.contains(panel)) return r;
      if (r.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING) found = r;
      else break;
    }
    return found;
  }
  const leafTexts = (el) => $$('*', el).filter((e) => !e.children.length)
    .map((e) => (e.textContent || '').replace(/\s+/g, '')).filter(Boolean);

  function readStock(row) {
    let shares = null;
    let value = null;
    const owned = row.querySelector('[data-name="ownedTab"], li[class*="stockOwned___"]');
    if (owned) {
      for (const t of leafTexts(owned)) {
        if (/^\$[\d,]+$/.test(t)) value = Number(digitsOf(t));
        else if (/^[\d,]+$/.test(t)) shares = Number(digitsOf(t));
        else if (/^none$/i.test(t)) shares = 0;
      }
    }
    let price = NaN;
    const pt = row.querySelector('[data-name="priceTab"], li[class*="stockPrice___"]');
    if (pt) {
      for (const txt of [pt.getAttribute('aria-label') || '', pt.textContent || '']) {
        const m = txt.replace(/\s+/g, '').match(/(\d[\d,]*\.\d{2})/);
        if (m) { price = Number(m[1].replace(/,/g, '')); break; }
      }
    }
    // Cross-check with value ÷ shares (both shown in the Owned column)
    const est = value && shares ? value / shares : NaN;
    if (est > 0 && (!(price > 0) || Math.abs(price - est) / est > 0.05)) price = est;
    const img = row.querySelector('img[src*="logos/"]');
    const m = img && (img.getAttribute('src') || '').match(/logos\/([A-Za-z]+)\./);
    return { price, shares, acr: m ? m[1].toUpperCase() : '' };
  }

  /** Torn's SELL or BUY input + button inside an open panel. kind = 'sell' | 'buy' */
  function findParts(scope, kind) {
    const other = kind === 'sell' ? 'buy' : 'sell';
    const typeable = (root) => $$('input', root).filter((i) =>
      !/^(hidden|checkbox|radio|submit|button|image|file)$/i.test(i.type) && !i.disabled && visible(i) && !i.closest('.tss2-bar'));
    const notOther = (i) => !i.closest('[class*="' + other + 'Block___"]');
    const labelOf = (b) => String(b.textContent || b.value || b.getAttribute('aria-label') || '').trim();
    const btns = $$('button, [role="button"], input[type="submit"], input[type="button"]', scope)
      .filter((b) => visible(b) && !b.closest('.tss2-bar'));
    let block = $$('[class*="' + kind + 'Block___"]', scope).find(visible) || null;
    const button = (block && btns.find((b) => block.contains(b))) ||
      btns.find((b) => new RegExp('(^|\\s)' + kind + '___').test(String(b.className))) ||
      btns.find((b) => new RegExp('^' + kind + '\\b', 'i').test(labelOf(b))) || null;
    if (!block && button) {
      for (let n = button.parentElement; n && n !== document.body; n = n.parentElement) {
        if (typeable(n).some(notOther)) { block = n; break; }
        if (n === scope) break;
      }
    }
    if (!block) return null;
    const inputs = typeable(block).filter(notOther);
    if (!inputs.length) return null;
    let input = inputs.find((i) => i.classList.contains('input-money')) || inputs[0];
    if (inputs.length > 1 && button) {
      const before = inputs.filter((i) => i.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (before.length) input = before.filter((i) => i.classList.contains('input-money')).pop() || before[before.length - 1];
    }
    const hidden = input.parentElement ? input.parentElement.querySelector('input.input-money[type="hidden"]') : null;
    return { input, hidden, button };
  }

  /** Set a value so React / Torn's money inputs notice it. */
  function setValue(input, v) {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (desc && desc.set) desc.set.call(input, v); else input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** Cash on hand: Torn's sidebar money, else the "$X will buy you" line in the buy box. */
  function readWallet(panel) {
    const el = document.getElementById('user-money');
    if (el) {
      const v = Number(el.getAttribute('data-money'));
      if (el.hasAttribute('data-money') && Number.isFinite(v)) return v;
      const t = digitsOf(el.textContent);
      if (t) return Number(t);
    }
    const m = (panel.textContent || '').replace(/\s+/g, ' ').match(/\$([\d,]+) will buy you/i);
    return m ? Number(digitsOf(m[1])) : null;
  }

  /** Most shares `cash` can buy (buying has no fee). */
  function buyFor(cash, price) {
    let n = Math.floor(cash / price);
    while (n > 0 && Math.ceil(n * price) > cash) n--;
    return Math.max(0, n);
  }

  /* ───────── the box ───────── */
  const CSS = `
.tss2-bar{display:flex;flex-direction:column;gap:8px;padding:10px 12px;margin:0 0 8px;background:#1f2125;border:1px solid #3d7a33;border-radius:6px;font:13px/1.4 Arial,Helvetica,sans-serif;color:#e4e4e4;text-align:left;box-sizing:border-box;text-transform:none;letter-spacing:normal;width:100%}
.tss2-bar *{box-sizing:border-box;text-transform:none;letter-spacing:normal}
.tss2-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}
.tss2-l{font-weight:bold;color:#d6d9dd;white-space:nowrap;margin:0;display:inline-block;min-width:92px}
.tss2-bar input.tss2-in{flex:1 1 150px;min-width:120px;max-width:240px;height:36px;padding:0 10px;margin:0;background:#111316;border:1px solid #555a62;border-radius:5px;color:#fff;font:bold 16px Arial,Helvetica,sans-serif;outline:none;-webkit-user-select:text;user-select:text}
.tss2-bar input.tss2-in:focus{border-color:#5fae4f}
.tss2-bar .tss2-buy input.tss2-in:focus{border-color:#4f8fd1}
.tss2-bar input.tss2-in::placeholder{color:#6f757d;font-weight:normal}
.tss2-out{flex:1 1 100%;font-size:13px;color:#c9cdd2}
.tss2-out:empty{display:none}
.tss2-out b{color:#fff}
.tss2-ok{color:#7fcb70}
.tss2-bad{color:#ef8a85}
.tss2-warn{color:#f0b54a}
.tss2-dim{color:#8d939b;font-size:12px}
.tss2-glow{outline:3px solid #5fae4f!important;outline-offset:2px!important}
.tss2-glow-buy{outline:3px solid #4f8fd1!important;outline-offset:2px!important}
.tss2-bar label.tss2-wal{flex:1 1 100%;display:flex;align-items:center;gap:7px;margin:0;font-size:12px;color:#c9cdd2;font-weight:normal;cursor:pointer}
.tss2-bar input.tss2-walcb{-webkit-appearance:checkbox;appearance:auto;display:inline-block;position:static;opacity:1;width:16px;height:16px;margin:0;flex:0 0 auto;accent-color:#5fae4f}
`;
  function injectCss() {
    if (document.getElementById('tss2-style')) return;
    const st = document.createElement('style');
    st.id = 'tss2-style';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  const KINDS = {
    sell: { label: 'Sell to get', hint: 'e.g. 50m, 1.2b, 750k' },
    buy: { label: 'Buy with', hint: 'e.g. 20m, or all' },
  };

  function addBox(panel) {
    const row = rowFor(panel);
    if (!row) return;
    const bar = document.createElement('div');
    bar.className = 'tss2-bar';
    bar.innerHTML = Object.keys(KINDS).map((k) =>
      '<div class="tss2-row tss2-' + k + '" data-kind="' + k + '">' +
      '<label class="tss2-l">' + KINDS[k].label + '</label>' +
      '<input class="tss2-in" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="' + KINDS[k].hint + '">' +
      (k === 'sell' ? '<label class="tss2-wal"><input type="checkbox" class="tss2-walcb"><span>Count the cash I already have (<b class="tss2-walamt">…</b>)</span></label>' : '') +
      '<div class="tss2-out"></div></div>').join('');
    // keep our clicks/keys away from Torn's own panel handlers
    ['click', 'mousedown', 'pointerdown', 'touchstart', 'keydown', 'keyup', 'keypress', 'input', 'change'].forEach((t) =>
      bar.addEventListener(t, (e) => { e.stopPropagation(); if (t === 'keydown' && e.key === 'Enter') e.preventDefault(); }));
    bar._panel = panel;
    bar._row = row;
    bar._last = {};
    const cb = bar.querySelector('.tss2-walcb');
    cb.checked = countWallet;
    cb.addEventListener('change', () => {
      countWallet = cb.checked;
      try { localStorage.setItem(WALLET_KEY, countWallet ? '1' : '0'); } catch (e) { /* ignore */ }
      $$('.tss2-walcb').forEach((x) => { x.checked = countWallet; });
      updateKind(bar, 'sell', true);
    });
    for (const k of Object.keys(KINDS)) {
      const inp = bar.querySelector('.tss2-' + k + ' .tss2-in');
      inp.value = amounts[k];
      inp.addEventListener('input', () => {
        amounts[k] = inp.value;
        try { sessionStorage.setItem(AMOUNT_KEY + '.' + k, amounts[k]); } catch (e) { /* ignore */ }
        updateKind(bar, k, true);
      });
    }
    panel.insertBefore(bar, panel.firstChild);
    update(bar, null);
  }

  /** forceKinds: null = auto (fill stocks we haven't filled yet), or 'sell'/'buy' */
  function update(bar, forceKind) {
    const row = rowFor(bar._panel);
    if (row && row !== bar._row) { bar._row = row; bar._last = {}; }
    for (const k of Object.keys(KINDS)) {
      const raw = bar.querySelector('.tss2-' + k + ' .tss2-in').value.trim();
      const auto = filledFor[k + ':' + (bar._row.id || '')] !== raw;
      updateKind(bar, k, forceKind === k || (forceKind === null && auto));
    }
  }

  function fill(bar, kind, parts, n, force) {
    // Fill when asked, or when the price moved and the box still holds our last number
    const ours = bar._last[kind] != null && digitsOf(parts.input.value) === String(bar._last[kind]);
    if (force || ours) {
      filledFor[kind + ':' + (bar._row.id || '')] = bar.querySelector('.tss2-' + kind + ' .tss2-in').value.trim();
      if (digitsOf(parts.input.value) !== String(n)) {
        setValue(parts.input, String(n));
        if (parts.hidden) setValue(parts.hidden, String(n));
      }
      bar._last[kind] = n;
      if (parts.button) parts.button.classList.add(kind === 'sell' ? 'tss2-glow' : 'tss2-glow-buy');
    }
    return digitsOf(parts.input.value) === String(n);
  }

  /** Empty the SELL box if it holds our number or Torn's "sell everything" default — so nothing is oversold. */
  function clearSell(bar, parts, owned) {
    const v = digitsOf(parts.input.value);
    if (!v) return;
    if (v === String(bar._last.sell) || (owned != null && v === String(owned))) {
      setValue(parts.input, '');
      if (parts.hidden) setValue(parts.hidden, '');
      bar._last.sell = null;
      if (parts.button) parts.button.classList.remove('tss2-glow');
    }
  }

  function updateKind(bar, kind, force) {
    const out = bar.querySelector('.tss2-' + kind + ' .tss2-out');
    const raw = bar.querySelector('.tss2-' + kind + ' .tss2-in').value.trim();
    if (!raw) { out.innerHTML = ''; bar._last[kind] = null; return; }
    const st = readStock(bar._row);
    const parts = findParts(bar._panel, kind);
    const closed = '<br><span class="tss2-dim">The ' + kind + ' box isn\'t open here (you can\'t trade while traveling, in hospital or in jail).</span>';
    const retype = '. Retype the amount to fill the ' + kind.toUpperCase() + ' box again.';

    if (kind === 'sell') {
      const wallet = readWallet(bar._panel);
      const walAmt = bar.querySelector('.tss2-walamt');
      if (walAmt) walAmt.textContent = wallet != null ? fmtMoney(wallet) + ' on hand' : 'not found';
      const amt = parseCash(raw);
      if (!(amt > 0)) { out.innerHTML = '<span class="tss2-bad">Type it like 50m, 1.2b or 750k</span>'; return; }
      if (!(st.price > 0)) { out.innerHTML = '<span class="tss2-bad">Couldn\'t read this stock\'s price.</span>'; return; }
      if (st.shares === 0) { out.innerHTML = '<span class="tss2-bad">You don\'t own this stock.</span>'; return; }
      // Only sell what's missing: plan amount minus the cash you already have
      const useWallet = countWallet && wallet != null && wallet > 0;
      const need = useWallet ? amt - wallet : amt;
      const math = useWallet ? '<span class="tss2-dim">' + fmtMoney(amt) + ' needed − ' + fmtMoney(wallet) +
        ' on hand = ' + (need > 0 ? 'sell for ' + fmtMoney(need) : 'nothing missing') + '</span><br>' : '';
      if (need <= 0) {
        if (parts) clearSell(bar, parts, st.shares);
        out.innerHTML = math + '<span class="tss2-ok">✓ You already have enough cash — no need to sell.</span>';
        return;
      }
      const n = sharesFor(need, st.price);
      if (st.shares != null && n > st.shares) {
        out.innerHTML = math + '<span class="tss2-bad">Not enough — all ' + fmtInt(st.shares) + ' shares only give ' +
          fmtMoney(netFor(st.shares, st.price)) + '.</span>';
        return;
      }
      let warn = '';
      const b = BENEFIT[st.acr];
      if (b && st.shares != null) {
        const bi = blockInfo(st.shares, b[0], b[1]);
        if (bi.blocks && n > bi.free) warn = '<br><span class="tss2-warn">⚠️ This breaks your benefit block (keep ' + fmtInt(st.shares - bi.free) + ' shares to keep it).</span>';
      }
      const what = 'Sell <b>' + fmtInt(n) + '</b> shares → you get <b>' + fmtMoney(netFor(n, st.price)) + '</b>';
      if (!parts) { out.innerHTML = math + what + warn + closed; return; }
      out.innerHTML = math + (fill(bar, kind, parts, n, force)
        ? '<span class="tss2-ok">✓</span> ' + what + '. Press SELL.' + warn
        : 'For ' + fmtMoney(need) + ' you need <b>' + fmtInt(n) + '</b> shares' + retype + warn);
      return;
    }

    // BUY: put cash into shares (no fee on buying)
    if (!(st.price > 0)) { out.innerHTML = '<span class="tss2-bad">Couldn\'t read this stock\'s price.</span>'; return; }
    const wallet = readWallet(bar._panel);
    const all = /^(all|max)$/i.test(raw);
    let cash = all ? wallet : parseCash(raw);
    if (all && wallet == null) { out.innerHTML = '<span class="tss2-bad">Couldn\'t read your cash on hand — type an amount.</span>'; return; }
    if (!(cash > 0)) { out.innerHTML = all ? '<span class="tss2-bad">You have no cash on hand.</span>' : '<span class="tss2-bad">Type it like 20m, 1.2b, or all</span>'; return; }
    let note = '';
    if (wallet != null && cash > wallet) { note = '<br><span class="tss2-warn">You only have ' + fmtMoney(wallet) + ' on hand, so this buys as much as that allows.</span>'; cash = wallet; }
    const n = buyFor(cash, st.price);
    if (n < 1) { out.innerHTML = '<span class="tss2-bad">Not enough for 1 share (' + fmtMoney(Math.ceil(st.price)) + ').</span>'; return; }
    const cost = Math.ceil(n * st.price);
    const left = wallet != null ? '<br><span class="tss2-dim">Cash left on hand after: ' + fmtMoney(Math.max(0, wallet - cost)) + '</span>' : '';
    const what = 'Buy <b>' + fmtInt(n) + '</b> shares for <b>' + fmtMoney(cost) + '</b>';
    if (!parts) { out.innerHTML = what + note + closed; return; }
    out.innerHTML = fill(bar, kind, parts, n, force)
      ? '<span class="tss2-ok">✓</span> ' + what + '. Press BUY.' + note + left
      : 'For ' + fmtMoney(cash) + ' you can buy <b>' + fmtInt(n) + '</b> shares' + retype + note;
  }

  function scan() {
    for (const p of $$(PANEL_SEL)) {
      if (!visible(p) || p.querySelector('.tss2-bar')) continue;
      if (p.parentElement && p.parentElement.closest(PANEL_SEL)) continue; // use the outer panel only
      if (!/sell|buy/i.test(p.textContent || '')) continue; // only the Owned (buy/sell) panel
      addBox(p);
    }
  }

  function init() {
    if (!(location.pathname === '/page.php' && new URLSearchParams(location.search).get('sid') === 'stocks')) return;
    injectCss();
    document.addEventListener('click', (e) => {
      const r = e.target && e.target.closest ? e.target.closest(ROW_SEL) : null;
      if (r) lastRow = r;
    }, true);
    scan();
    let t = null;
    new MutationObserver(() => { if (!t) t = setTimeout(() => { t = null; scan(); }, 120); })
      .observe(document.body, { childList: true, subtree: true });
    // Keep the number right if the price moves before you press SELL
    setInterval(() => {
      $$('.tss2-bar').forEach((bar) => { if (bar.isConnected) update(bar, false); }); // false = only refresh our own numbers
    }, 1500);
    window.__tornStockSeller2 = { parseCash, netFor, sharesFor, blockInfo, buyFor };
  }

  if (document.body) init();
  else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
