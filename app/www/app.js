/* Filling Station – 20 L pails and 210 L drums filled on the ZM510 scale (read only) */
(function () {
  'use strict';

  const REPO = 'm9r1u5/Filling-Station';
  const APK = 'FillingStation.apk';
  const LIVE_MS = 400;
  const STALE_MS = 4000;
  const $ = (id) => document.getElementById(id);
  const C = window.Capacitor;
  const isNative = !!(C && C.isNativePlatform && C.isNativePlatform());

  const store = {
    get(k, d) { try { const v = localStorage.getItem('fill.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('fill.' + k, JSON.stringify(v)); } catch (e) {} }
  };

  // When the page comes from the PC program itself (http://pc:8093) use that address.
  const servedByBridge = !isNative && location.protocol === 'http:' && !!location.host;
  let bridgeUrl = store.get('url', servedByBridge ? location.host : '');
  let demo = store.get('demo', !bridgeUrl);
  if (/[?&]demo=1/.test(location.search)) demo = true;

  let live = null;          // last /api/live answer
  let lastOk = 0, lastErr = '';
  let tab = 'station';

  // ---------- helpers ----------
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (k) => { const p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const niceD = (k) => parseKey(k).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const shortD = (k) => parseKey(k).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
  const hm = (iso) => (iso || '').slice(11, 16);
  const hms = (iso) => (iso || '').slice(11, 19);
  const unit = () => (live && live.live && live.live.unit) || 'kg';
  const dens = () => (live && live.density) || 0;
  const cname = (c) => (c === '210' ? '210 L drum' : '20 L pail');
  const cplural = (c) => (c === '210' ? '210 L drums' : '20 L pails');

  function fmt(v, dp) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    dp = dp === undefined ? 2 : dp;
    return Number(v).toLocaleString('en-ZA', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }
  function signed(v, dp) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    dp = dp === undefined ? 2 : dp;
    const r = Number(Math.abs(v).toFixed(dp));
    return (r === 0 ? '±' : v > 0 ? '+' : '−') + fmt(Math.abs(v), dp);
  }
  const litres = (kg) => { const d = dens(); return d > 0 && kg !== null && kg !== undefined ? kg / d : null; };
  const lt = (kg, dp) => { const l = litres(kg); return l === null ? '' : fmt(l, dp === undefined ? 0 : dp) + ' L'; };
  const csvNum = (v, dp) => (v === null || v === undefined || isNaN(v) ? '' : Number(v).toFixed(dp === undefined ? 2 : dp));
  const csvTxt = (t) => '"' + String(t == null ? '' : t).replace(/"/g, '""') + '"';
  const ICON = {
    '20': '<svg viewBox="0 0 40 44"><rect x="7" y="4" width="26" height="5" rx="1.5" fill="#222"/><rect x="11" y="2" width="5" height="3" rx="1" fill="#e53935"/><path d="M7 9h26l-2 31H9z" fill="#3d7ed8"/><rect x="7" y="9" width="26" height="5" fill="#eef2f5"/></svg>',
    '210': '<svg viewBox="0 0 40 44"><rect x="7" y="3" width="26" height="38" rx="3" fill="#2f6fd0"/><rect x="6" y="2" width="28" height="3" rx="1.5" fill="#25589f"/><rect x="6" y="15" width="28" height="2" fill="#25589f"/><rect x="6" y="28" width="28" height="2" fill="#25589f"/><rect x="6" y="39" width="28" height="3" rx="1.5" fill="#25589f"/></svg>'
  };
  const PILL = { ok: '<span class="pill ok">OK</span>', under: '<span class="pill under">UNDER</span>', over: '<span class="pill over">OVER</span>' };
  const setHtml = (el, h) => { if (el.dataset.h !== h) { el.innerHTML = h; el.dataset.h = h; } };

  // ---------- talking to the PC program (or the demo) ----------
  function baseUrl(u) {
    u = (u || '').trim().replace(/\/+$/, '');
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
    return u;
  }
  async function fetchJson(url, ms, opts) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 4000);
    try {
      const r = await fetch(url, Object.assign({ signal: ctl.signal, cache: 'no-store' }, opts || {}));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  async function api(path, params, ms) {
    if (demo) return Demo.api(path, params || {});
    if (!bridgeUrl) throw new Error('Set the PC program address in Settings');
    const q = params ? '?' + Object.keys(params).map((k) => k + '=' + encodeURIComponent(params[k])).join('&') : '';
    return fetchJson(baseUrl(bridgeUrl) + path + q, ms || 6000);
  }
  async function post(path, body) {
    if (demo) return Demo.post(path, body);
    return fetchJson(baseUrl(bridgeUrl) + path, 8000, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
  }

  // ---------- LIVE ----------
  let liveBusy = false;
  async function pollLive() {
    if (liveBusy || (!demo && !bridgeUrl)) return;
    liveBusy = true;
    try {
      live = await api('/api/live', null, 3000);
      lastOk = Date.now(); lastErr = '';
      if (live.name) { $('title').textContent = live.name; document.title = live.name; }
    } catch (e) {
      lastErr = e.name === 'AbortError' ? 'PC program not answering' : (e.message || 'Error');
    } finally { liveBusy = false; }
  }
  const fresh = () => !!live && Date.now() - lastOk < STALE_MS;

  function renderConn() {
    const c = $('conn'); c.className = 'conn';
    if (demo) { c.classList.add('demo'); $('connText').textContent = 'Demo'; }
    else if (!bridgeUrl) { c.classList.add('bad'); $('connText').textContent = 'Not set up'; }
    else if (fresh() && live.demo) { c.classList.add('demo'); $('connText').textContent = 'Demo (PC)'; }
    else if (fresh() && live.live && live.live.online) { c.classList.add('ok'); $('connText').textContent = 'Live'; }
    else if (fresh()) { c.classList.add('bad'); $('connText').textContent = 'No scale'; }
    else { c.classList.add('bad'); $('connText').textContent = 'Offline'; }
  }

  // ---------- the station picture ----------
  (function buildRollers() {
    let h = '';
    for (let x = 12; x < 440; x += 20.5) {
      if ((x > 126 && x < 146) || (x > 310 && x < 330)) continue;
      h += `<circle cx="${x.toFixed(1)}" cy="293" r="7.2" fill="url(#roll)" stroke="#4b5258" stroke-width="1"/>`;
    }
    $('rollers').innerHTML = h;
  })();

  const LANCE_UP = 18, LANCE_DRUM = 46, LANCE_PAIL = 128;
  function renderScene(ok, st, shownCont, frac) {
    const onScale = st === 'ready' || st === 'filling' || st === 'full' || st === 'nodata';
    $('ctDrum').classList.toggle('off', !(onScale && shownCont === '210'));
    $('ctPail').classList.toggle('off', !(onScale && shownCont === '20'));
    const down = ok && (st === 'ready' || st === 'filling' || st === 'full');
    const cy = !down ? LANCE_UP : shownCont === '210' ? LANCE_DRUM : LANCE_PAIL;
    $('lance').style.transform = `translateY(${cy}px)`;

    const f = Math.max(0, Math.min(1.08, frac || 0));
    // drum inside 115..287, pail inside 214..287
    const yD = 287 - f * 160, yP = 287 - f * 66;
    $('oilDrum').setAttribute('y', yD); $('oilDrum').setAttribute('height', Math.max(0, 289 - yD));
    $('surfDrum').setAttribute('y1', yD); $('surfDrum').setAttribute('y2', yD); $('surfDrum').style.display = f > 0.005 ? '' : 'none';
    $('oilPail').setAttribute('y', yP); $('oilPail').setAttribute('height', Math.max(0, 289 - yP));
    $('surfPail').setAttribute('y1', yP); $('surfPail').setAttribute('y2', yP); $('surfPail').style.display = f > 0.005 ? '' : 'none';

    const filling = ok && st === 'filling';
    const tip = cy + 82;
    const s = $('stream');
    s.setAttribute('y1', tip); s.setAttribute('y2', Math.max(tip + 4, shownCont === '210' ? yD : yP));
    s.setAttribute('opacity', filling ? 1 : 0);
    $('bGreen').classList.toggle('lit', filling);
    $('bRed').classList.toggle('lit', ok && st === 'full');

    const m = $('scnMsg');
    let msg = '';
    if (!ok) msg = 'No weight from the scale';
    else if (st === 'empty') msg = 'Put a ' + cname(shownCont) + ' on the scale';
    m.textContent = msg; m.setAttribute('opacity', msg ? 1 : 0);
    m.setAttribute('y', st === 'empty' || !ok ? 250 : 70);
  }

  function weightText(lv) {
    if (lv.weight === null || lv.weight === undefined) return '------';
    const dp = Math.min(Math.max(lv.dp || 0, 0), 3);
    return Number(lv.weight).toFixed(dp);
  }

  function renderStation() {
    renderConn();
    if (tab !== 'station') return;
    const lv = live && live.live;
    const ok = fresh() && lv && lv.online;
    const flash = Math.floor(Date.now() / 700) % 2 === 0;
    const f = (live && live.fill) || { state: 'nodata' };
    const job = Date.now() < jobEditUntil ? jobLocal : (live && live.job) || jobLocal;
    const con = (live && live.containers) || { target20: 17.6, tol20: 0.2, target210: 184.8, tol210: 1 };
    const st = ok ? f.state : 'nodata';
    const last = f.last;
    const shownCont = st === 'full' && last ? last.container : job.container;
    const tgt = shownCont === '210' ? con.target210 : con.target20;
    const tol = shownCont === '210' ? con.tol210 : con.tol20;

    // ZM510-style display
    const w = $('zmW');
    if (!live || !fresh()) { w.textContent = flash ? '------' : ''; w.classList.add('dim'); }
    else if (!ok) { w.textContent = lv.err ? 'Error' : flash ? '------' : ''; w.classList.add('dim'); }
    else if (lv.over) { w.textContent = flash ? 'OVER' : ''; w.classList.remove('dim'); }
    else if (lv.under) { w.textContent = flash ? 'UNDER' : ''; w.classList.remove('dim'); }
    else { w.textContent = weightText(lv); w.classList.remove('dim'); }
    $('zmU').textContent = unit();
    $('zmMode').textContent = lv && lv.mode === 'N' ? 'Net' : 'Gross';
    $('zmMode').classList.toggle('on', !!(ok && lv.mode));
    $('zmZero').classList.toggle('on', !!(ok && Number(lv.weight) === 0));
    $('zmMot').classList.toggle('on', !!(ok && (lv.motion === true || (lv.motion == null && !f.steady))));
    $('zmInfo').textContent = cname(job.container) + ' · fill ' + fmt(job.container === '210' ? con.target210 : con.target20) + ' ' + unit() + (job.product ? ' · ' + job.product : '');
    $('zmNet').textContent = ok && (st === 'filling' || st === 'full') ? 'in: ' + fmt(f.sofar) + ' ' + unit() : ok && st === 'ready' && f.baseWeight !== null ? 'container ' + fmt(f.baseWeight) + ' ' + unit() : '';
    $('zmMini').textContent = !ok ? '-----' : weightText(lv);
    $('zmMiniU').textContent = unit() + ' ' + (lv && lv.mode === 'N' ? 'N' : 'G');

    // picture
    let frac = 0;
    if (ok && st === 'filling') frac = f.sofar / tgt;
    else if (ok && st === 'full' && last) frac = last.net / (last.target || tgt);
    renderScene(ok, st, shownCont, frac);

    // set-up banner
    const sb = $('setupBanner');
    let bh = '';
    if (!demo && bridgeUrl && fresh() && live.demo) bh = '🔌 Not connected to the ZM510 yet<small>Tap here to enter the scale\'s IP address. Until then the weights are made up (demo).</small>';
    else if (!demo && bridgeUrl && fresh() && lv && !lv.online) bh = '🔌 No weight from the ZM510<small>Tap here for Fault finding.</small>';
    sb.hidden = !bh;
    if (bh && sb.dataset.h !== bh) { sb.innerHTML = bh; sb.dataset.h = bh; sb.dataset.go = live.demo ? 'settings' : 'fault'; }

    // fill state
    let cls = st, title = '', sub = '';
    if (!demo && !bridgeUrl) { cls = 'nodata'; title = 'Not set up'; sub = 'Open ⚙ Settings and enter the PC program address.'; }
    else if (!fresh()) { cls = 'nodata'; title = 'PC program not answering'; sub = (lastErr || 'Waiting…') + ' – see Fault finding'; }
    else if (!ok) { cls = 'nodata'; title = 'No weight from the scale'; sub = (lv.error || 'Waiting for the indicator') + ' – see Fault finding'; }
    else if (st === 'empty') { title = 'Scale empty'; sub = 'Put a ' + cname(job.container) + ' on the scale'; }
    else if (st === 'ready') { title = 'Ready to fill'; sub = cname(job.container) + ' on the scale – fill weight ' + fmt(tgt) + ' ' + unit(); }
    else if (st === 'filling') {
      const pct = Math.round(f.sofar / tgt * 100);
      title = 'Filling… ' + Math.max(0, pct) + '%';
      sub = fmt(f.sofar) + ' of ' + fmt(tgt) + ' ' + unit();
      if (f.flowPerMin > 0.5) {
        const left = Math.max(0, tgt - f.sofar) / f.flowPerMin * 60;
        sub += ' · ' + fmt(f.flowPerMin, 1) + ' ' + unit() + '/min · about ' + (left < 90 ? Math.round(left) + ' s' : (left / 60).toFixed(1) + ' min') + ' left';
      }
    } else if (st === 'full' && last) {
      const diff = last.net - last.target;
      cls = last.status;
      if (last.status === 'ok') { title = 'Full ✔ ' + fmt(last.net) + ' ' + unit(); sub = 'OK – ' + signed(diff) + ' from ' + fmt(last.target) + ' · take it off'; }
      else if (last.status === 'under') { title = 'UNDER ' + fmt(last.net) + ' ' + unit(); sub = fmt(-diff) + ' ' + unit() + ' short of ' + fmt(last.target) + ' – top up'; }
      else { title = 'OVER ' + fmt(last.net) + ' ' + unit(); sub = fmt(diff) + ' ' + unit() + ' more than ' + fmt(last.target) + ' (allowed ±' + fmt(last.tol) + ')'; }
      if (last.flag) sub += ' · ' + last.flag;
      if (live.source === 'print') sub += ' · recorded when PRINT is pressed';
    } else { title = 'Waiting…'; }
    $('fState').className = 'fstate ' + cls;
    $('fTitle').textContent = title; $('fSub').textContent = sub;
    const max = tgt * 1.15;
    const sofar = ok && (st === 'filling' || st === 'full') ? f.sofar : 0;
    $('fFill').style.width = Math.max(0, Math.min(100, sofar / max * 100)) + '%';
    $('fTgt').style.left = (tgt / max * 100) + '%';
    $('fTol').style.left = ((tgt - tol) / max * 100) + '%'; $('fTol').style.width = (2 * tol / max * 100) + '%';

    // container buttons
    document.querySelectorAll('#choose .cbtn').forEach((b) => b.classList.toggle('on', b.dataset.c === job.container));
    $('t20').textContent = 'fill ' + fmt(con.target20) + ' kg' + (dens() > 0 ? ' · ' + lt(con.target20, 1) : '');
    $('t210').textContent = 'fill ' + fmt(con.target210, 1) + ' kg' + (dens() > 0 ? ' · ' + lt(con.target210, 1) : '');
    syncJobInputs(job);

    // today
    const t = live && live.today;
    $('todayDate').textContent = niceD(key(new Date()));
    if (t) {
      const tile = (c) => {
        const s = t[c] || { count: 0, net: 0, under: 0, over: 0, avg: 0 };
        const tg = c === '210' ? con.target210 : con.target20;
        return `<div class="tile"><div class="tt">${ICON[c]} ${cplural(c)}</div><div class="big">${s.count}</div>
          <div class="ln">${fmt(s.net, 1)} ${unit()}${dens() > 0 ? ' · ' + lt(s.net) : ''}</div>
          <div class="ln">${s.count ? 'avg ' + fmt(s.avg) + ' (' + signed(s.avg - tg) + ')' : '&nbsp;'}${s.under ? ' · <span class="warn">' + s.under + ' under</span>' : ''}${s.over ? ' · <span class="neg">' + s.over + ' over</span>' : ''}</div></div>`;
      };
      const a = t['20'] || { count: 0, net: 0 }, b = t['210'] || { count: 0, net: 0 };
      const tot = `<div class="tile wide2"><div class="ln">Total today: <b>${a.count + b.count}</b> containers · <b>${fmt(a.net + b.net, 1)} ${unit()}</b>${dens() > 0 ? ' · <b>' + lt(a.net + b.net) + '</b>' : ''}</div></div>`;
      setHtml($('todayTiles'), tile('20') + tile('210') + tot);
    }
    const rec = live && live.recent ? live.recent.map(flHtml).join('') || '<p class="small">No fills in the last 7 days.</p>' : '';
    setHtml($('recent'), rec);
  }

  function flHtml(f) {
    const d = f.end.slice(0, 10);
    const when = (d === key(new Date()) ? hms(f.end) : shortD(d) + ' ' + hm(f.end));
    const bits = [when];
    if (f.product) bits.push(esc(f.product));
    if (f.batch) bits.push(esc(f.batch));
    if (f.seconds) bits.push(fmt(f.seconds, 0) + ' s');
    bits.push('fill ' + fmt(f.target));
    return `<div class="fl ${f.voided ? 'voided' : ''}" data-id="${f.id}">
      <div class="ic">${ICON[f.container] || ''}</div>
      <div class="body">
        <div class="top"><span>${cname(f.container)} · ${fmt(f.net)} ${esc(f.unit || unit())}</span><span>${f.voided ? '<span class="pill void">CROSSED OUT</span>' : PILL[f.status] || ''}</span></div>
        <div class="sub">${bits.join(' · ')}${f.source === 'print' ? ' · from PRINT' : ''}</div>
        ${f.flag ? `<div class="flag">⚠ ${esc(f.flag)}</div>` : ''}
        ${f.note ? `<div class="note">📝 ${esc(f.note)}</div>` : ''}
      </div></div>`;
  }

  // ---------- what is being filled (pail / drum, product, batch) ----------
  let jobLocal = { container: '20', product: '', batch: '' };
  let jobEditUntil = 0;
  function syncJobInputs(job) {
    jobLocal = job;
    if (Date.now() < jobEditUntil) return;
    if (document.activeElement !== $('jProduct') && $('jProduct').value !== (job.product || '')) $('jProduct').value = job.product || '';
    if (document.activeElement !== $('jBatch') && $('jBatch').value !== (job.batch || '')) $('jBatch').value = job.batch || '';
  }
  async function saveJob(patch) {
    const j = Object.assign({}, jobLocal, patch);
    jobLocal = j; jobEditUntil = Date.now() + 2500;
    if (live) live.job = j;
    renderStation();
    try {
      const r = await post('/api/job', j);
      $('jMsg').textContent = r.ok ? '' : '✖ ' + (r.message || 'Not saved');
      pollLive();
    } catch (e) { $('jMsg').textContent = '✖ Not saved – is the PC program running?'; }
  }
  $('choose').addEventListener('click', (e) => { const b = e.target.closest('.cbtn'); if (b) saveJob({ container: b.dataset.c }); });
  let jobTimer = null;
  ['jProduct', 'jBatch'].forEach((id) => {
    $(id).addEventListener('input', () => {
      jobEditUntil = Date.now() + 4000;
      clearTimeout(jobTimer);
      jobTimer = setTimeout(() => saveJob({ product: $('jProduct').value.trim(), batch: $('jBatch').value.trim() }), 900);
    });
    $(id).addEventListener('change', () => { clearTimeout(jobTimer); saveJob({ product: $('jProduct').value.trim(), batch: $('jBatch').value.trim() }); });
  });
  function rememberProducts(list) {
    const known = new Set(store.get('products', []));
    list.forEach((f) => { if (f.product) known.add(f.product); });
    const arr = [...known].slice(-30);
    store.set('products', arr);
    $('prodList').innerHTML = arr.map((p) => `<option value="${esc(p)}">`).join('');
  }

  // ---------- FILLS ----------
  let fData = null;
  function setRange(q) {
    const t = today();
    let a = t, b = t;
    if (q === 'yesterday') { a = b = addDays(t, -1); }
    else if (q === 'week') { a = addDays(t, -((t.getDay() + 6) % 7)); }
    else if (q === 'month') { a = new Date(t.getFullYear(), t.getMonth(), 1); }
    $('fFrom').value = key(a); $('fTo').value = key(b);
    document.querySelectorAll('#fQuick button').forEach((x) => x.classList.toggle('on', x.dataset.q === q));
    if (tab === 'fills') loadFills();
  }
  async function loadFills() {
    $('fMsg').textContent = 'Loading…';
    try {
      fData = await api('/api/fills', { from: $('fFrom').value, to: $('fTo').value }, 20000);
      $('fMsg').textContent = '';
      rememberProducts(fData.fills || []);
    } catch (e) { fData = null; $('fMsg').textContent = '✖ Could not load: ' + (e.message || e); }
    const prods = [...new Set(((fData && fData.fills) || []).map((f) => f.product).filter(Boolean))].sort();
    const cur = $('fProd').value;
    $('fProd').innerHTML = '<option value="">All products</option>' + prods.map((p) => `<option ${p === cur ? 'selected' : ''}>${esc(p)}</option>`).join('');
    renderFills();
  }
  function filtered(includeVoid) {
    const c = $('fCont').value, p = $('fProd').value;
    return ((fData && fData.fills) || []).filter((f) => (includeVoid || !f.voided) && (c === 'all' || f.container === c) && (!p || f.product === p));
  }
  function stats(list) {
    const s = { count: list.length, net: 0, under: 0, over: 0, min: null, max: null, secs: 0, nSecs: 0, dev: 0 };
    list.forEach((f) => {
      s.net += f.net; if (f.status === 'under') s.under++; if (f.status === 'over') s.over++;
      s.min = s.min === null ? f.net : Math.min(s.min, f.net); s.max = s.max === null ? f.net : Math.max(s.max, f.net);
      if (f.seconds > 0) { s.secs += f.seconds; s.nSecs++; }
      s.dev += f.net - f.target;
    });
    s.avg = s.count ? s.net / s.count : null;
    s.avgDev = s.count ? s.dev / s.count : null;
    s.avgSecs = s.nSecs ? s.secs / s.nSecs : null;
    return s;
  }
  function renderFills() {
    const list = filtered(false), all = filtered(true);
    const u = (fData && fData.unit) || unit();
    const conts = $('fCont').value === 'all' ? ['20', '210'] : [$('fCont').value];
    let h = '';
    conts.forEach((c) => {
      const s = stats(list.filter((f) => f.container === c));
      h += `<div class="tile"><div class="tt">${ICON[c]} ${cplural(c)}</div><div class="big">${s.count}</div>
        <div class="ln">${fmt(s.net, 1)} ${u}${dens() > 0 ? ' · ' + lt(s.net) : ''}</div>
        <div class="ln">${s.count ? 'avg ' + fmt(s.avg) + ' (' + signed(s.avgDev) + ') · ' + fmt(s.min) + '–' + fmt(s.max) : '&nbsp;'}</div>
        <div class="ln">${s.count ? (s.under ? '<span class="warn">' + s.under + ' under</span>' : '0 under') + ' · ' + (s.over ? '<span class="neg">' + s.over + ' over</span>' : '0 over') + (s.avgSecs ? ' · ' + fmt(s.avgSecs, 0) + ' s each' : '') : '&nbsp;'}</div></div>`;
    });
    const tot = stats(list);
    h += `<div class="tile wide2"><div class="ln">Total: <b>${tot.count}</b> containers · <b>${fmt(tot.net, 1)} ${u}</b>${dens() > 0 ? ' · <b>' + lt(tot.net) + '</b>' : ''}${all.length > list.length ? ' · ' + (all.length - list.length) + ' crossed out' : ''}</div></div>`;
    $('fSum').innerHTML = fData ? h : '';

    // by product
    const byP = {};
    list.forEach((f) => { const k = f.product || '(no product)'; const r = byP[k] || (byP[k] = { p: 0, d: 0, kg: 0 }); if (f.container === '210') r.d++; else r.p++; r.kg += f.net; });
    const pk = Object.keys(byP).sort();
    $('fProdWrap').hidden = pk.length < 1;
    $('fProdTbl').innerHTML = pk.length ? `<tr><th>Product</th><th>Pails</th><th>Drums</th><th>${u}</th>${dens() > 0 ? '<th>Litres</th>' : ''}</tr>` +
      pk.map((k) => `<tr><td>${esc(k)}</td><td>${byP[k].p}</td><td>${byP[k].d}</td><td>${fmt(byP[k].kg, 1)}</td>${dens() > 0 ? '<td>' + fmt(litres(byP[k].kg), 0) + '</td>' : ''}</tr>`).join('') : '';

    // by day
    const days = {};
    list.forEach((f) => { const d = f.end.slice(0, 10); const r = days[d] || (days[d] = { p: 0, d: 0, kg: 0, bad: 0 }); if (f.container === '210') r.d++; else r.p++; r.kg += f.net; if (f.status !== 'ok') r.bad++; });
    const dk = Object.keys(days).sort();
    $('fDaysCard').hidden = $('fFrom').value === $('fTo').value || dk.length < 1;
    $('fDays').innerHTML = `<tr><th>Date</th><th>Pails</th><th>Drums</th><th>${u}</th>${dens() > 0 ? '<th>Litres</th>' : ''}<th>Out of tol.</th></tr>` +
      dk.map((k) => `<tr><td>${shortD(k)}</td><td>${days[k].p}</td><td>${days[k].d}</td><td>${fmt(days[k].kg, 1)}</td>${dens() > 0 ? '<td>' + fmt(litres(days[k].kg), 0) + '</td>' : ''}<td class="${days[k].bad ? 'warn' : ''}">${days[k].bad || '–'}</td></tr>`).join('');

    const show = all.slice(0, 400);
    $('fList').innerHTML = fData ? (show.map(flHtml).join('') || '<p class="small center">No fills in this period.</p>') + (all.length > show.length ? `<p class="small center">Showing the newest ${show.length} of ${all.length}. Export to see them all.</p>` : '') : '';
  }
  $('fQuick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setRange(b.dataset.q); });
  ['fFrom', 'fTo'].forEach((id) => $(id).addEventListener('change', () => { document.querySelectorAll('#fQuick button').forEach((x) => x.classList.remove('on')); loadFills(); }));
  ['fCont', 'fProd'].forEach((id) => $(id).addEventListener('change', renderFills));

  // ---------- note / cross out ----------
  let noteFill = null;
  document.addEventListener('click', (e) => {
    const el = e.target.closest('.fl');
    if (!el) return;
    const id = +el.dataset.id;
    const all = [].concat((fData && fData.fills) || [], (live && live.recent) || [], ffFills || []);
    noteFill = all.find((f) => f.id === id);
    if (!noteFill) return;
    $('noteTitle').textContent = cname(noteFill.container) + ' · ' + fmt(noteFill.net) + ' ' + (noteFill.unit || unit());
    $('noteInfo').textContent = niceD(noteFill.end.slice(0, 10)) + ', ' + hms(noteFill.start) + '–' + hms(noteFill.end) + ' · fill ' + fmt(noteFill.target) + ' ±' + fmt(noteFill.tol) + ' · ' + (noteFill.voided ? 'crossed out' : noteFill.status.toUpperCase()) +
      (noteFill.product ? ' · ' + noteFill.product : '') + (noteFill.batch ? ' · ' + noteFill.batch : '') + ' · before ' + fmt(noteFill.before) + ', after ' + fmt(noteFill.after);
    $('noteIn').value = noteFill.note || ''; $('noteMsg').textContent = ''; $('voidPw').value = '';
    $('voidBox').open = false;
    $('voidSum').textContent = noteFill.voided ? 'Count this fill again' : 'Cross out this fill';
    $('voidBtn').textContent = noteFill.voided ? 'Count it again' : 'Cross out';
    $('noteBox').hidden = false;
  });
  function refreshAfterEdit() { if (tab === 'fills') loadFills(); else if (tab === 'fault') loadFfFills(); pollLive(); }
  $('noteCancel').onclick = () => { $('noteBox').hidden = true; };
  $('noteBox').addEventListener('click', (e) => { if (e.target.id === 'noteBox') $('noteBox').hidden = true; });
  $('noteSave').onclick = async () => {
    if (!noteFill) return;
    $('noteMsg').textContent = 'Saving…';
    try {
      const j = await post('/api/note', { id: noteFill.id, note: $('noteIn').value.trim() });
      if (!j.ok) { $('noteMsg').textContent = '✖ ' + j.message; return; }
      noteFill.note = $('noteIn').value.trim();
      $('noteBox').hidden = true;
      refreshAfterEdit();
    } catch (e) { $('noteMsg').textContent = '✖ Could not save – is the PC program running?'; }
  };
  $('voidBtn').onclick = async () => {
    if (!noteFill) return;
    $('noteMsg').textContent = 'Saving…';
    try {
      const j = await post('/api/void', { id: noteFill.id, voided: !noteFill.voided, password: $('voidPw').value });
      $('noteMsg').textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
      if (j.ok) { noteFill.voided = !noteFill.voided; setTimeout(() => { $('noteBox').hidden = true; }, 700); refreshAfterEdit(); }
    } catch (e) { $('noteMsg').textContent = '✖ Could not reach the PC program.'; }
  };

  // ---------- export: CSV, PDF, message ----------
  const sname = () => (live && live.name) || $('title').textContent || 'Filling Station';
  const fileTag = () => sname().replace(/[^A-Za-z0-9]+/g, '_');
  const rangeTxt = () => ($('fFrom').value === $('fTo').value ? niceD($('fFrom').value) : niceD($('fFrom').value) + ' to ' + niceD($('fTo').value));
  const filterTxt = () => ($('fCont').value === 'all' ? '' : ' · ' + cplural($('fCont').value)) + ($('fProd').value ? ' · ' + $('fProd').value : '');
  async function saveFile(name, data, mime, isB64, msgEl, title) {
    if (isNative && C.Plugins && C.Plugins.Filesystem && C.Plugins.Share) {
      try {
        const opt = isB64 ? {} : { encoding: 'utf8' };
        const saved = await C.Plugins.Filesystem.writeFile(Object.assign({ path: name, data, directory: 'DOCUMENTS' }, opt)).then(() => true, () => false);
        const res = await C.Plugins.Filesystem.writeFile(Object.assign({ path: name, data, directory: 'CACHE' }, opt));
        msgEl.textContent = (saved ? '✔ Saved in Documents as ' + name + '. ' : '') + 'Choose Drive, WhatsApp, email or a printer app.';
        await C.Plugins.Share.share({ title, files: [res.uri], dialogTitle: title });
      } catch (e) { if (!/cancel/i.test(String((e && e.message) || e))) msgEl.textContent = '✖ Could not save: ' + ((e && e.message) || e); }
      return;
    }
    const bytes = isB64 ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: mime }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    msgEl.textContent = '✔ Saved to Downloads as ' + name + (mime === 'application/pdf' ? ' – open it to print.' : '.');
  }
  const printed = () => 'Printed: ' + new Date().toLocaleString('en-ZA');
  const fname = (ext) => `${fileTag()}_fills_${$('fFrom').value}${$('fFrom').value === $('fTo').value ? '' : '_to_' + $('fTo').value}.${ext}`;

  $('fCsv').onclick = () => {
    const list = filtered(true);
    if (!list.length) { $('fMsg').textContent = 'Nothing to export.'; return; }
    const u = unit(), d = dens();
    const lines = [['Date', 'Start', 'End', 'Container', 'Product', 'Batch', 'Net (' + u + ')', d > 0 ? 'Litres' : '', 'Fill weight (' + u + ')', 'Difference (' + u + ')', 'Result', 'Fill time (s)', 'Weight before (' + u + ')', 'Weight after (' + u + ')', 'Recorded from', 'Note', 'Crossed out'].map(csvTxt).join(',')];
    list.slice().reverse().forEach((f) => lines.push([csvTxt(f.end.slice(0, 10)), csvTxt(hms(f.start)), csvTxt(hms(f.end)), csvTxt(cname(f.container)), csvTxt(f.product), csvTxt(f.batch),
      csvNum(f.net), d > 0 ? csvNum(f.net / d, 1) : '', csvNum(f.target), csvNum(f.net - f.target), csvTxt(f.status.toUpperCase()), csvNum(f.seconds, 0), csvNum(f.before), csvNum(f.after), csvTxt(f.source === 'print' ? 'PRINT' : 'weight'),
      csvTxt([f.flag, f.note].filter(Boolean).join(' | ')), csvTxt(f.voided ? 'yes' : '')].join(',')));
    saveFile(fname('csv'), '﻿' + lines.join('\r\n'), 'text/csv', false, $('fMsg'), sname() + ' fills');
  };
  $('fPdf').onclick = () => {
    const list = filtered(true);
    if (!list.length) { $('fMsg').textContent = 'Nothing to print.'; return; }
    const u = unit(), d = dens();
    const head = ['Date', 'Time', 'Container', 'Product', 'Batch', 'Note', 'Net', 'Fill wt', 'Diff', 'Result'].concat(d > 0 ? ['Litres'] : []);
    const units = ['', '', '', '', '', '', u, u, u, ''].concat(d > 0 ? ['L'] : []);
    const rows = list.slice().reverse().map((f) => ({
      cells: [shortD(f.end.slice(0, 10)), hms(f.end), cname(f.container), (f.product || '').slice(0, 18), (f.batch || '').slice(0, 14), ((f.voided ? '(CROSSED OUT) ' : '') + [f.flag, f.note].filter(Boolean).join(' | ')).slice(0, 40),
        fmt(f.net), fmt(f.target), signed(f.net - f.target), f.voided ? '-' : f.status.toUpperCase()].concat(d > 0 ? [fmt(f.net / d, 1)] : [])
    }));
    const live2 = filtered(false);
    const notes = ['20', '210'].map((c) => {
      const s = stats(live2.filter((f) => f.container === c));
      return { text: `${cplural(c)}: ${s.count}   total ${fmt(s.net, 1)} ${u}${d > 0 ? ' (' + lt(s.net) + ')' : ''}   average ${fmt(s.avg)} ${u}   under ${s.under}   over ${s.over}`, bold: true };
    });
    const tot = stats(live2);
    notes.push({ text: `Total: ${tot.count} containers, ${fmt(tot.net, 1)} ${u}${d > 0 ? ' (' + lt(tot.net) + ' at ' + d + ' kg/L)' : ''}. Crossed-out fills are listed but not counted.`, size: 8 });
    const pdf = window.makePdf(sname() + ' - fills', `${rangeTxt()}${filterTxt()}    ${printed()}`, head, units, rows, null, { leftCols: 6, notes });
    saveFile(fname('pdf'), btoa(pdf), 'application/pdf', true, $('fMsg'), sname() + ' fills (PDF)');
  };
  $('fShare').onclick = async () => {
    const list = filtered(false);
    if (!fData) { $('fMsg').textContent = 'Nothing to share.'; return; }
    const u = unit();
    let text = `${sname()} – fills\n${rangeTxt()}${filterTxt()}\n`;
    ['20', '210'].forEach((c) => {
      const s = stats(list.filter((f) => f.container === c));
      if (s.count || $('fCont').value === c) text += `\n${cplural(c)}: ${s.count}\n  ${fmt(s.net, 1)} ${u}${dens() > 0 ? ' · ' + lt(s.net) : ''}${s.count ? '\n  avg ' + fmt(s.avg) + ' ' + u + ' · under ' + s.under + ' · over ' + s.over : ''}\n`;
    });
    const tot = stats(list);
    text += `\nTotal: ${tot.count} containers · ${fmt(tot.net, 1)} ${u}${dens() > 0 ? ' · ' + lt(tot.net) : ''}`;
    try {
      if (isNative && C.Plugins && C.Plugins.Share) await C.Plugins.Share.share({ title: sname() + ' fills', text, dialogTitle: 'Share' });
      else if (navigator.share) await navigator.share({ title: sname() + ' fills', text });
      else { await navigator.clipboard.writeText(text); $('fMsg').textContent = '✔ Copied – paste it into WhatsApp or an email.'; }
    } catch (e) { /* cancelled */ }
  };

  // ---------- FAULT FINDING ----------
  let diag = null, diagAt = 0, diagErr = '', ffPaused = false, ffFills = null, ffFillsAt = 0;
  async function pollDiag() {
    if (tab !== 'fault' || (!demo && !bridgeUrl)) return;
    try { diag = await api('/api/diag', null, 3000); diagAt = Date.now(); diagErr = ''; }
    catch (e) { diagErr = e.name === 'AbortError' ? 'not answering' : (e.message || 'error'); }
    renderFault();
    if (Date.now() - ffFillsAt > 30000) loadFfFills();
  }
  async function loadFfFills() {
    ffFillsAt = Date.now();
    try { const j = await api('/api/fills', { from: key(new Date()), to: key(new Date()) }, 10000); ffFills = j.fills || []; } catch (e) { /* keep */ }
    renderFault();
  }
  const ageTxt = (ms) => (ms < 0 ? 'never' : ms < 1500 ? 'now' : ms < 60000 ? Math.round(ms / 1000) + ' s ago' : ms < 3600000 ? Math.round(ms / 60000) + ' min ago' : Math.round(ms / 3600000) + ' h ago');
  const durTxt = (s) => (s < 0 ? '–' : s < 60 ? s + ' s' : s < 3600 ? Math.floor(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + Math.floor((s % 3600) / 60) + ' min');

  function renderFault() {
    if (tab !== 'fault') return;
    const reach = diag && Date.now() - diagAt < STALE_MS;
    const d = reach ? diag.diag : null;
    const items = [];
    let blocked = false;
    const add = (ok, title, okTxt, badTxt, warn) => {
      if (blocked) { items.push({ cls: 'skip', i: '–', title, d: 'Fix the step above first.' }); return; }
      if (ok) items.push({ cls: warn ? 'warn' : 'ok', i: warn ? '!' : '✓', title, d: okTxt });
      else { items.push({ cls: 'bad', i: '✖', title, d: badTxt }); blocked = true; }
    };
    if (!demo && !bridgeUrl) add(false, 'This screen → PC program', '', 'No PC address set. Open ⚙ Settings and type the address shown in the Filling Station window on the PC.');
    else add(reach, servedByBridge ? 'This screen → PC program' : 'This phone → PC program',
      demo ? 'Demo mode on this phone (no PC needed).' : 'The PC program answers' + (diag && diag.demo ? ' – but it is in DEMO mode (' + esc(diag.demoReason) + '), so the weights are made up.' : '.'),
      `Not answering (${esc(diagErr || 'waiting')}). Check:<ul><li>FillingBridge.exe is running on the PC (its black window is open)</li><li>${isNative ? 'the phone is on the work Wi-Fi, not mobile data' : 'the PC is switched on and on the network'}</li><li>the PC address in ⚙ Settings is right</li><li>Windows Firewall allows the program (Private networks)</li></ul>`, diag && diag.demo);
    if (d) {
      add(d.connected, 'PC program → ZM510 connection',
        diag.connection + (d.connectedForS >= 0 ? ' · connected for ' + durTxt(d.connectedForS) : '') + (d.reconnects > 0 ? ' · ' + d.reconnects + ' reconnect' + (d.reconnects === 1 ? '' : 's') + ' since the program started' : ''),
        `${esc(d.error || 'Not connected')}.<ul><li>Is the ZM510 switched on (display lit)?</li><li>Network cable plugged in at the indicator and at the network switch (lights on the socket)?</li><li>Is the scale's IP address in ⚙ Settings the same as under About → Enet on the ZM510 (see the quick guide below)?</li><li>Port number as set up by the scale company?</li></ul>`,
        d.reconnects > 5);
      add(d.dataAgeMs >= 0 && d.dataAgeMs < 3000, 'Data coming from the ZM510',
        'Last data ' + ageTxt(d.dataAgeMs) + ' · ' + fmt(d.lines, 0) + ' lines received' + (d.asking ? ' · asking with SMA W (' + fmt(d.asks, 0) + ' requests)' : ''),
        `Connected, but nothing ${d.dataAgeMs < 0 ? 'has come' : 'since ' + ageTxt(d.dataAgeMs)}${d.asking ? ', and the indicator does not answer the SMA weight request' : ''}. The indicator's port must be set to send the weight continuously or to answer SMA requests – ask the scale company to check the Ethernet / serial output set-up.`);
      add(d.weightAgeMs >= 0 && d.weightAgeMs < 3000, 'Weight understood',
        fmt(d.weights, 0) + ' weights read' + (d.badLines ? ' · ' + fmt(d.badLines, 0) + ' lines not understood (normal for tickets / headings)' : ''),
        'Data arrives, but no weight could be read from it. Look at "Data from the indicator" below – the orange lines are not understood. Send a screenshot of them to whoever set up the app.');
      add(!d.err && !d.over && !d.under, 'Indicator status',
        'No error, no overload.',
        d.err ? 'The indicator reports an error (dashes or an E status). Look at the ZM510 display: <b>BSQ Error</b> = no communication with the weighing base – check the cable from the scale platform to the indicator.' : d.over ? 'OVERLOAD – more weight than the scale is made for, or something is jammed against the platform.' : 'UNDERLOAD – weight well below zero: the platform may be lifted or something pulls it up; check, then press ZERO with the scale empty.');
      const f = diag.fill || {};
      const w = d.weight;
      if (!blocked) {
        if (f.state === 'empty' && w !== null && w !== 0) items.push({ cls: 'warn', i: '!', title: 'Zero', d: `Scale looks empty but reads ${fmt(w)} ${esc(d.unit)}, not 0. Check nothing touches the platform (drip tray, hose, dirt under the rollers), then press <b>ZERO</b> on the ZM510.` });
        else if (f.state === 'empty') items.push({ cls: 'ok', i: '✓', title: 'Zero', d: 'Empty scale reads 0.' });
        else items.push({ cls: 'ok', i: '•', title: 'Zero', d: 'Checked when the scale is empty.' });
        items.push({ cls: f.steady ? 'ok' : 'warn', i: f.steady ? '✓' : '~', title: 'Steady', d: f.steady ? 'The weight is steady.' : f.state === 'filling' ? 'Moving – filling.' : 'The weight is moving. If it never settles with nothing happening: vibration, the lance or hose pulling on the container, something touching the platform.' });
      }
    }
    setHtml($('ffChain'), items.map((x) => `<div class="chk c-${x.cls}"><div class="i">${x.i}</div><div><div class="t">${x.title}</div><div class="d">${x.d}</div></div></div>`).join(''));
    $('ffAge').textContent = reach ? 'live' : '';

    // numbers
    let nums = '';
    if (d) {
      const n = (l, v) => `<div><span>${l}</span><b>${v}</b></div>`;
      nums = n('Weight', d.weight === null ? '–' : fmt(d.weight, Math.min(3, d.dp || 0)) + ' ' + esc(d.unit)) +
        n('Gross / net', d.mode === 'N' ? 'Net' : d.mode === 'G' ? 'Gross' : 'not sent') +
        n('Motion', d.motion === true ? 'yes' : d.motion === false ? 'no' : 'not sent') +
        n('Fill state', esc((diag.fill && diag.fill.state) || '–')) +
        n('Starting point', diag.fill && diag.fill.baseWeight !== null ? fmt(diag.fill.baseWeight) : '–') +
        n('Reading', esc(diag.readMode) + (d.asking ? ' (asking)' : '')) +
        n('Fills from', diag.source === 'print' ? 'PRINT ticket' : 'weight') +
        n('Lines in', fmt(d.lines, 0)) + n('Weights', fmt(d.weights, 0)) + n('Not understood', fmt(d.badLines, 0)) +
        n('SMA requests', fmt(d.asks, 0)) + n('PRINT tickets', fmt(d.tickets, 0)) + n('Bytes in', fmt(d.bytes, 0)) +
        n('Reconnects', fmt(d.reconnects, 0)) + n('Last data', ageTxt(d.dataAgeMs)) + n('PC program', esc(diag.bridge || '–'));
    }
    setHtml($('ffNums'), nums || '<p class="small">No data from the PC program.</p>');

    // filling checks from today's fills
    setHtml($('ffFill'), fillChecks());

    // raw lines
    if (!ffPaused && diag) {
      const raw = diag.raw || [];
      const h = raw.map((r) => `<span class="tm">${esc(r.t)}</span> <span class="k-${esc(r.kind)}">${esc(r.text).replace(/ /g, '·')}</span>`).join('\n') || 'Nothing received yet.';
      const el = $('ffRaw');
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
      if (el.dataset.h !== h) { el.innerHTML = h; el.dataset.h = h; if (atEnd) el.scrollTop = el.scrollHeight; }
    }
  }
  $('ffPause').onclick = () => { ffPaused = !ffPaused; $('ffPause').textContent = ffPaused ? 'Resume' : 'Pause'; };

  function fillChecks() {
    const list = (ffFills || []).filter((f) => !f.voided);
    if (!ffFills) return '<p class="small">Loading today\'s fills…</p>';
    if (!list.length) return '<p class="small">No fills yet today – the checks start after the first fills.</p>';
    let h = '';
    ['20', '210'].forEach((c) => {
      const l = list.filter((f) => f.container === c);
      if (!l.length) return;
      const s = stats(l);
      const tol = l[0].tol || 0;
      const rates = l.filter((f) => f.seconds > 2).map((f) => f.net / f.seconds * 60);
      const avgRate = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
      const lastF = l[0];
      const lastRate = lastF.seconds > 2 ? lastF.net / lastF.seconds * 60 : null;
      const msgs = [];
      if (s.avgDev > tol / 2 && tol > 0) msgs.push(['warn', `Fills run heavy: on average ${signed(s.avgDev)} kg. The valve closes a little late – the in-flight (dribble) setting on the ZM510 may need adjusting.`]);
      else if (s.avgDev < -tol / 2 && tol > 0) msgs.push(['warn', `Fills run light: on average ${signed(s.avgDev)} kg. The valve closes a little early – check the in-flight (dribble) setting on the ZM510.`]);
      if ((s.under + s.over) / s.count > 0.1 && s.count >= 5) msgs.push(['bad', `${s.under + s.over} of ${s.count} fills out of tolerance today.`]);
      if (lastRate && avgRate && lastRate < avgRate * 0.7 && rates.length >= 3) msgs.push(['warn', `The last fill was slow: ${fmt(lastRate, 1)} kg/min against ${fmt(avgRate, 1)} kg/min usual today. Check the pump, the strainer / filter, the air supply to the lance valve.`]);
      if (s.max - s.min > tol * 4 && tol > 0 && s.count >= 3) msgs.push(['warn', `Fill weights spread widely today (${fmt(s.min)} to ${fmt(s.max)} kg) – a sticking valve or changing pressure from the pump.`]);
      if (!msgs.length) msgs.push(['ok', 'Fills look normal.']);
      h += `<div class="chk c-${msgs[0][0]}"><div class="i">${msgs[0][0] === 'ok' ? '✓' : '!'}</div><div><div class="t">${cplural(c)} · ${s.count} today</div>
        <div class="d">average ${fmt(s.avg)} kg (${signed(s.avgDev)} from the fill weight) · ${fmt(s.min)}–${fmt(s.max)} kg${avgRate ? ' · ' + fmt(avgRate, 1) + ' kg/min · ' + fmt(s.avgSecs, 0) + ' s per fill' : ''}
        <ul>${msgs.map((m) => '<li>' + m[1] + '</li>').join('')}</ul></div></div></div>`;
    });
    return h;
  }

  // ---------- tabs ----------
  function showTab(t) {
    tab = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    ['station', 'fills', 'fault'].forEach((x) => { $('tab-' + x).hidden = x !== t; });
    if (t === 'station') renderStation();
    if (t === 'fills') loadFills();
    if (t === 'fault') { ffFillsAt = 0; pollDiag(); }
    window.scrollTo(0, 0);
  }
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) showTab(g.dataset.goto); });

  // ---------- settings (admin password protected) ----------
  let adminPw = '';
  let focusIpNext = false;
  const showOnly = (ids) => ['gate', 'localBox', 'connBox', 'aboutBox'].forEach((x) => { $(x).hidden = !ids.includes(x); });
  async function openSettings(focusIp) {
    adminPw = '';
    focusIpNext = focusIp === true;
    $('inUrl').value = bridgeUrl; $('inDemo').checked = demo;
    $('ver').textContent = window.APP_VERSION || 'dev';
    ['testResult', 'updResult', 'gMsg', 'cfResult', 'cfAdminResult', 'cfTestResult', 'lockNote', 'lockState'].forEach((x) => { $(x).textContent = ''; });
    ['gPw', 'gNew1', 'gNew2', 'cfNewPw', 'cfNewPw2'].forEach((x) => { $(x).value = ''; });
    $('cfTestLines').hidden = true;
    $('settings').hidden = false;
    if (demo || !bridgeUrl) { showOnly(['localBox', 'aboutBox']); $('demoRow').hidden = false; return; }
    showOnly([]);
    $('lockNote').textContent = 'Checking…';
    let j;
    try { j = await fetchJson(baseUrl(bridgeUrl) + '/api/config', 4000); }
    catch (e) { $('lockNote').textContent = '⚠ Can\'t reach the PC program – check the PC address.'; showOnly(['localBox', 'aboutBox']); return; }
    $('lockNote').textContent = '';
    $('gLogin').hidden = !j.hasPassword;
    $('gCreate').hidden = j.hasPassword || !j.isPc;
    $('gNone').hidden = j.hasPassword || j.isPc;
    $('gAddr').hidden = !!j.isPc;
    showOnly(['gate']);
    setTimeout(() => { const f = j.hasPassword ? $('gPw') : $('gNew1'); if (!f.closest('[hidden]')) f.focus(); }, 50);
  }
  function closeSettings() { adminPw = ''; $('settings').hidden = true; }
  async function unlockWith(pw) {
    const j = await post('/api/unlock', { password: pw });
    if (!j.ok) return j.message || 'Wrong admin password.';
    adminPw = pw;
    fillConn(j);
    showOnly(['localBox', 'connBox', 'aboutBox']);
    $('demoRow').hidden = false;
    $('lockState').textContent = '🔓 unlocked';
    if (focusIpNext) { focusIpNext = false; setTimeout(() => { $('cfHost').scrollIntoView({ block: 'center' }); $('cfHost').focus(); }, 50); }
    return null;
  }
  $('gUnlock').onclick = async () => {
    const pw = $('gPw').value; if (!pw) { $('gMsg').textContent = 'Type the admin password.'; return; }
    $('gMsg').textContent = 'Checking…';
    try { const why = await unlockWith(pw); $('gMsg').textContent = why ? '✖ ' + why : ''; if (why) $('gPw').select(); }
    catch (e) { $('gMsg').textContent = '✖ Could not reach the PC program.'; }
  };
  $('gPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('gUnlock').click(); });
  $('gCreateBtn').onclick = async () => {
    const a = $('gNew1').value, b = $('gNew2').value;
    if (a.length < 4) { $('gMsg').textContent = '✖ Use at least 4 characters.'; return; }
    if (a !== b) { $('gMsg').textContent = '✖ The two passwords are not the same.'; return; }
    $('gMsg').textContent = 'Saving…';
    try {
      const j = await post('/api/admin-password', { newPassword: a });
      if (!j.ok) { $('gMsg').textContent = '✖ ' + j.message; return; }
      const why = await unlockWith(a);
      $('gMsg').textContent = why ? '✖ ' + why : '';
      if (!why) $('cfAdminResult').textContent = '✔ Admin password created. Remember it – you need it to open Settings.';
    } catch (e) { $('gMsg').textContent = '✖ Could not reach the PC program.'; }
  };
  $('gAddr').onclick = () => { $('localBox').hidden = false; $('demoRow').hidden = true; $('inUrl').focus(); };
  $('btnSettings').onclick = () => openSettings(false);
  $('setupBanner').onclick = () => { if ($('setupBanner').dataset.go === 'fault') showTab('fault'); else openSettings(true); };
  $('btnClose').onclick = closeSettings;
  $('settings').addEventListener('click', (e) => { if (e.target.id === 'settings') closeSettings(); });
  $('btnTest').onclick = async () => {
    const out = $('testResult'); const u = $('inUrl').value.trim();
    if (!u) { out.textContent = 'Enter the address first.'; return; }
    out.textContent = 'Testing…';
    try {
      const j = await fetchJson(baseUrl(u) + '/api/live', 4000);
      out.textContent = j.live && j.live.online ? `✔ Connected – ${j.name}: ${fmt(j.live.weight)} ${j.live.unit}${j.demo ? ' (PC is in demo mode)' : ''}` : '⚠ PC program found, but it is not getting a weight from the ZM510 – see Fault finding.';
    } catch (e) { out.textContent = '✖ No answer. Check the address, that the PC program is running and that the phone is on the work network.'; }
  };
  $('btnSave').onclick = () => {
    const wasUrl = bridgeUrl;
    bridgeUrl = $('inUrl').value.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (!$('demoRow').hidden) demo = $('inDemo').checked || !bridgeUrl; else demo = !bridgeUrl;
    store.set('url', bridgeUrl); store.set('demo', demo);
    live = null; lastOk = 0; diag = null;
    $('testResult').textContent = '✔ Saved.';
    pollLive().then(() => { renderStation(); if (!demo && (bridgeUrl !== wasUrl || !adminPw)) setTimeout(() => openSettings(false), 600); });
  };

  function showConnFields() {
    const t = $('cfType').value;
    document.querySelectorAll('.cf-serial').forEach((e) => { e.hidden = t !== 'serial'; });
    if (t === 'serial') $('cfMore').open = true;
  }
  $('cfType').onchange = showConnFields;
  const num = (id) => parseFloat(String($(id).value).replace(',', '.'));
  function showLitres() {
    const d = num('cfDens');
    $('cfLitres').textContent = d > 0 ? `At ${d} kg/L: pail ${fmt(num('cfT20') / d, 1)} L, drum ${fmt(num('cfT210') / d, 1)} L. 0 hides litres.` : 'Litres are hidden (density 0).';
  }
  ['cfT20', 'cfT210', 'cfDens'].forEach((id) => $(id).addEventListener('input', showLitres));
  function fillConn(j) {
    const c = j.config || {};
    $('connRunning').textContent = 'Now: ' + (j.running || '') + (j.lineError ? '  ⚠ ' + j.lineError : '');
    $('cfName').value = c.name || 'Filling Station';
    $('cfType').value = c.type || 'tcp';
    $('cfHost').value = c.host || '';
    $('cfPort').value = String(c.port || 10001);
    const ports = [...new Set([...(j.comPorts || []), c.comPort].filter(Boolean))];
    $('cfCom').innerHTML = ports.map((p) => `<option ${p === c.comPort ? 'selected' : ''}>${esc(p)}</option>`).join('') || '<option value="">No COM ports found</option>';
    $('cfBaud').value = String(c.baud || 9600);
    $('cfParity').value = c.parity || 'None';
    $('cfBits').value = `${c.dataBits || 8},${c.stopBits || 1}`;
    $('cfMode').value = c.readMode || 'auto';
    const k = c.containers || {};
    $('cfT20').value = k.target20 ?? 17.6; $('cfTol20').value = k.tol20 ?? 0.2;
    $('cfT210').value = k.target210 ?? 184.8; $('cfTol210').value = k.tol210 ?? 1;
    $('cfDens').value = c.density ?? 0.88;
    const dt = c.detect || {};
    $('cfSource').value = dt.source || 'weight';
    $('cfZero').value = dt.zeroBand ?? 0.2; $('cfBand').value = dt.steadyBand ?? 0.1; $('cfSecs').value = dt.steadySeconds ?? 1.5; $('cfPct').value = dt.minFillPct ?? 60;
    showLitres();
    showConnFields();
  }
  async function loadConn() {
    if (!adminPw) return;
    try { const j = await post('/api/unlock', { password: adminPw }); if (j.ok) fillConn(j); } catch (e) { /* PC not reachable */ }
  }
  $('cfSetPw').onclick = async () => {
    const a = $('cfNewPw').value, b = $('cfNewPw2').value, out = $('cfAdminResult');
    if (a.length < 4) { out.textContent = '✖ Use at least 4 characters.'; return; }
    if (a !== b) { out.textContent = '✖ The two passwords are not the same.'; return; }
    try {
      const j = await post('/api/admin-password', { password: adminPw, newPassword: a });
      out.textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
      if (j.ok) { adminPw = a; $('cfNewPw').value = ''; $('cfNewPw2').value = ''; }
    } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
  };
  function connBody() {
    const bits = $('cfBits').value.split(',');
    const v = (id, d) => (isNaN(num(id)) ? d : num(id));
    return {
      name: $('cfName').value.trim() || 'Filling Station', type: $('cfType').value,
      host: $('cfHost').value.trim(), port: parseInt($('cfPort').value, 10) || 10001,
      comPort: $('cfCom').value, baud: +$('cfBaud').value, parity: $('cfParity').value, dataBits: +bits[0], stopBits: +bits[1],
      readMode: $('cfMode').value, density: v('cfDens', 0.88),
      containers: { target20: v('cfT20', 17.6), tol20: v('cfTol20', 0.2), target210: v('cfT210', 184.8), tol210: v('cfTol210', 1) },
      detect: { source: $('cfSource').value, zeroBand: v('cfZero', 0.2), steadyBand: v('cfBand', 0.1), steadySeconds: v('cfSecs', 1.5), minFillPct: v('cfPct', 60) },
      password: adminPw
    };
  }
  const ipOk = (ip) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(ip);
  function ipBody() {
    const b = connBody();
    if (b.type !== 'tcp') { b.type = 'tcp'; $('cfType').value = 'tcp'; showConnFields(); }
    return b;
  }
  function showTestLines(lines) {
    const el = $('cfTestLines');
    el.hidden = !(lines && lines.length);
    el.textContent = (lines || []).map((l) => l.replace(/ /g, '·')).join('\n');
  }
  async function testWith(b, out) {
    out.textContent = 'Listening to the indicator for a few seconds…'; showTestLines([]);
    try {
      const j = await post('/api/test', b);
      out.textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
      showTestLines(j.lines);
    } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
  }
  $('cfTest').onclick = () => {
    const b = $('cfType').value === 'serial' ? connBody() : ipBody();
    if (b.type === 'tcp' && !ipOk(b.host)) { $('cfTestResult').textContent = '✖ Type the IP address like 192.168.1.70'; return; }
    testWith(b, $('cfTestResult'));
  };
  async function saveConn(b, out) {
    out.textContent = 'Saving…';
    try {
      const j = await post('/api/config', b);
      out.textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
      if (j.ok) setTimeout(() => { pollLive().then(() => { renderStation(); loadConn().then(() => { out.textContent = '✔ ' + j.message; }); }); }, 1500);
    } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
  }
  $('cfSaveIp').onclick = () => {
    const b = $('cfType').value === 'serial' ? connBody() : ipBody();
    if (b.type === 'tcp' && !ipOk(b.host)) { $('cfTestResult').textContent = '✖ Type the IP address like 192.168.1.70'; return; }
    saveConn(b, $('cfTestResult'));
  };
  $('cfHost').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('cfSaveIp').click(); });
  $('cfSave').onclick = () => saveConn(connBody(), $('cfResult'));

  // ---------- Update ----------
  function cmpVer(a, b) {
    const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
    return 0;
  }
  $('btnUpdate').onclick = async () => {
    const out = $('updResult');
    if (!isNative && servedByBridge) {
      // on the PC (or a browser pointed at it): update the PC program itself
      out.textContent = 'Checking for updates…';
      try {
        const j = await fetchJson('/api/update', 30000, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ password: adminPw }) });
        if (j.result === 'latest') { out.textContent = 'You have the latest version (' + j.version + ').'; return; }
        if (j.result !== 'updating') { out.textContent = '✖ ' + (j.status || j.result); return; }
        const from = j.version, until = Date.now() + 180000;
        const wait = async () => {
          try {
            const s = await fetchJson('/api/live', 2000);
            if (s.bridge && s.bridge !== from) { out.textContent = '✔ Updated to ' + s.bridge + '. Reloading…'; setTimeout(() => location.reload(), 800); return; }
            out.textContent = s.updateStatus || 'Updating…';
            if (/failed/i.test(s.updateStatus || '')) return;
          } catch (e) { out.textContent = 'Restarting…'; }
          if (Date.now() < until) setTimeout(wait, 1500); else out.textContent = 'Update is taking long – check the Filling Station window on the PC.';
        };
        setTimeout(wait, 1500);
      } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
      return;
    }
    if (!isNative) {
      out.textContent = 'Reloading latest version…';
      try { if ('serviceWorker' in navigator) { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); } } catch (e) {}
      setTimeout(() => location.reload(), 400);
      return;
    }
    out.textContent = 'Checking…';
    try {
      const j = await fetchJson(`https://api.github.com/repos/${REPO}/releases/latest`, 8000);
      const latest = String(j.tag_name || '').replace(/^v/, '');
      if (latest && cmpVer(latest, window.APP_VERSION || '0') <= 0) { out.textContent = 'You have the latest version (' + latest + ').'; return; }
      out.textContent = 'Downloading version ' + latest + '… open the file to install.';
    } catch (e) { out.textContent = 'Opening download…'; }
    window.open(`https://github.com/${REPO}/releases/latest/download/${APK}`, '_system');
  };

  // ---------- demo (phone only, no PC needed) ----------
  const Demo = (() => {
    let seed = 510;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const cfg = { containers: { target20: 17.6, tol20: 0.2, target210: 184.8, tol210: 1.0 }, detect: { zeroBand: 0.2, steadyBand: 0.1, steadySeconds: 1.5, minFillPct: 60, source: 'weight' }, density: 0.88 };
    const job = Object.assign({ container: '20', product: '15W40', batch: '' }, store.get('demoJob', {}));
    const fills = [];
    const raw = [];
    const iso = window.FillLogic.iso;
    const R = (v) => Math.round(v * 1000) / 1000;
    let id = 1;
    // history: last 30 days
    (function seedHistory() {
      const prods = ['15W40', 'SAE 30', 'Hydraulic 68', 'Hydraulic 46', 'ATF', 'Gear oil 90'];
      for (let back = 30; back >= 1; back--) {
        const day = addDays(today(), -back);
        if (day.getDay() === 0 || (day.getDay() === 6 && rnd() < 0.7)) continue;
        let t = day.getTime() + (7 * 60 + Math.floor(rnd() * 40)) * 60000;
        const runs = 2 + Math.floor(rnd() * 3);
        for (let r = 0; r < runs; r++) {
          const c = rnd() < 0.35 ? '210' : '20';
          const prod = prods[Math.floor(rnd() * prods.length)];
          const n = c === '210' ? 4 + Math.floor(rnd() * 14) : 15 + Math.floor(rnd() * 60);
          const tg = c === '210' ? cfg.containers.target210 : cfg.containers.target20, tl = c === '210' ? cfg.containers.tol210 : cfg.containers.tol20;
          for (let i = 0; i < n; i++) {
            const secs = c === '210' ? 70 + rnd() * 25 : 15 + rnd() * 6;
            const x = rnd();
            const net = R(tg + (x < 0.04 ? -tl * (1.2 + rnd()) : x < 0.08 ? tl * (1.2 + rnd()) : (rnd() - 0.5) * tl * 1.4));
            const tare = c === '210' ? 9 + rnd() * 0.6 : 0.9 + rnd() * 0.15;
            const start = t; t += secs * 1000;
            const f = { id: id++, start: iso(start), end: iso(t), container: c, product: prod, batch: 'B' + key(day).slice(5).replace('-', '') + '-' + (r + 1), before: R(tare), after: R(tare + net), net, target: tg, tol: tl, source: 'weight', unit: 'kg', seconds: Math.round(secs), note: null, voided: false, gross: null, tare: null, flag: null };
            f.status = net < tg - tl ? 'under' : net > tg + tl ? 'over' : 'ok';
            if (f.status !== 'ok' && rnd() < 0.5) f.note = f.status === 'under' ? 'Topped up by hand' : 'Decanted back';
            fills.push(f);
            t += (c === '210' ? 25 + rnd() * 30 : 6 + rnd() * 10) * 1000;
          }
          t += (20 + rnd() * 70) * 60000;
        }
      }
    })();
    const tracker = window.FillLogic.createTracker(() => cfg, () => job, (f) => { f.id = Math.max(f.id, id++); fills.push(f); });
    // simulated ZM510
    let w = 0, step = 'empty', until = Date.now() + 3000, tare = 0, goal = 0, motion = false, lines = 0;
    function line(text, kind) { raw.push({ t: new Date().toTimeString().slice(0, 8) + '.' + Math.floor(new Date().getMilliseconds() / 100), text, kind }); while (raw.length > 60) raw.shift(); }
    line('Demo mode on this phone – these lines are made up', 'info');
    function tick() {
      const now = Date.now(), drum = job.container === '210';
      motion = false;
      if (step === 'empty') { w = 0; if (now >= until) { tare = drum ? 9 + rnd() * 0.6 : 0.9 + rnd() * 0.15; step = 'placing'; until = now + 1200; } }
      else if (step === 'placing') { motion = true; w = tare + (rnd() - 0.5) * (drum ? 3 : 0.6); if (now >= until) { w = tare; step = 'ready'; until = now + 3000 + rnd() * 3000; } }
      else if (step === 'ready') {
        w = tare;
        if (now >= until) {
          const tg = drum ? cfg.containers.target210 : cfg.containers.target20, tl = drum ? cfg.containers.tol210 : cfg.containers.tol20, x = rnd();
          goal = tare + tg + (x < 0.06 ? -tl * (1.3 + rnd()) : x < 0.1 ? tl * (1.3 + rnd()) : (rnd() - 0.5) * tl * 1.2);
          step = 'filling';
        }
      } else if (step === 'filling') {
        motion = true;
        const rate = goal - w > (drum ? 12 : 1.6) ? (drum ? 5.5 : 1.5) : (drum ? 0.9 : 0.25);
        w = Math.min(goal, w + rate * 0.2);
        if (w >= goal) { step = 'full'; until = now + 5000 + rnd() * 4000; }
      } else if (step === 'full') { if (now >= until) { step = 'removing'; until = now + 1000; } }
      else if (step === 'removing') { motion = true; w *= 0.5; if (now >= until) { w = 0; step = 'empty'; until = now + 4000 + rnd() * 6000; } }
      let shown = Math.round((w + (motion ? 0 : (rnd() - 0.5) * 0.02)) * 100) / 100;
      if (Math.abs(shown) < 0.015) shown = 0;
      lines++;
      if (lines % 10 === 1) line((shown === 0 ? 'Z' : ' ') + '1G' + (motion ? 'M' : ' ') + shown.toFixed(2).padStart(11) + ' kg', 'weight');
      tracker.sample(now, shown, motion);
      cur = shown; curMotion = motion;
    }
    let cur = 0, curMotion = false, running = false;
    const start = () => { if (!running) { running = true; setInterval(tick, 200); } };
    const inRange = (f, a, b) => { const d = f.end.slice(0, 10); return d >= a && d <= b; };
    function summary(a, b) {
      const out = {};
      ['20', '210'].forEach((c) => {
        const l = fills.filter((f) => !f.voided && f.container === c && inRange(f, a, b));
        const net = l.reduce((s, f) => s + f.net, 0);
        out[c] = { count: l.length, net: R(net), under: l.filter((f) => f.status === 'under').length, over: l.filter((f) => f.status === 'over').length, avg: l.length ? R(net / l.length) : 0 };
      });
      return out;
    }
    const newest = (a, b) => fills.filter((f) => inRange(f, a, b)).sort((x, y) => y.id - x.id);
    const liveObj = () => ({ online: true, connected: true, error: '', ageMs: 100, unit: 'kg', dp: 2, weight: cur, mode: 'G', motion: curMotion, over: false, under: false, err: false });
    return {
      api(path, p) {
        start();
        const tk = key(new Date());
        if (path === '/api/live') {
          return Promise.resolve({
            bridge: null, demo: false, name: 'Filling Station', density: cfg.density, source: 'weight', connection: 'Demo', time: Date.now(),
            live: liveObj(), fill: tracker.status(Date.now()), job: Object.assign({}, job), containers: cfg.containers,
            today: summary(tk, tk), recent: newest(key(addDays(new Date(), -7)), tk).slice(0, 8)
          });
        }
        if (path === '/api/fills') return Promise.resolve({ from: p.from, to: p.to, unit: 'kg', density: cfg.density, fills: newest(p.from, p.to) });
        if (path === '/api/diag') {
          return Promise.resolve({
            bridge: 'phone demo', demo: false, connection: 'Demo (phone)', readMode: 'auto', source: 'weight', detect: cfg.detect,
            diag: Object.assign(liveObj(), { dataAgeMs: 150, weightAgeMs: 150, connectedForS: Math.round(performance.now() / 1000), lines, weights: lines, badLines: 0, bytes: lines * 21, asks: 0, asking: false, tickets: 0, reconnects: 0 }),
            fill: tracker.status(Date.now()), raw: raw.slice()
          });
        }
        return Promise.reject(new Error('Not in demo'));
      },
      post(path, b) {
        if (path === '/api/job') { job.container = b.container === '210' ? '210' : '20'; job.product = (b.product || '').slice(0, 40); job.batch = (b.batch || '').slice(0, 40); store.set('demoJob', job); return Promise.resolve({ ok: true, job }); }
        const f = fills.find((x) => x.id === b.id);
        if (path === '/api/note') { if (f) f.note = b.note || null; return Promise.resolve({ ok: !!f, message: f ? 'Saved' : 'Fill not found' }); }
        if (path === '/api/void') { if (f) f.voided = !!b.voided; return Promise.resolve({ ok: !!f, message: f ? (b.voided ? 'Fill crossed out – not counted' : 'Fill counted again') : 'Fill not found' }); }
        return Promise.resolve({ ok: false, message: 'Not available in demo mode' });
      }
    };
  })();

  // ---------- start ----------
  $('ver').textContent = window.APP_VERSION || 'dev';
  $('prodList').innerHTML = store.get('products', []).map((p) => `<option value="${esc(p)}">`).join('');
  setRange('today');
  if ('serviceWorker' in navigator && window.isSecureContext && !isNative) navigator.serviceWorker.register('sw.js').catch(() => {});
  pollLive().then(renderStation);
  setInterval(pollLive, LIVE_MS);
  setInterval(renderStation, 200);
  setInterval(pollDiag, 1000);
  if (!demo && !bridgeUrl) setTimeout(() => openSettings(false), 900);
})();
