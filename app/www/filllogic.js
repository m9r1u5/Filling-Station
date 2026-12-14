/* How a fill is recognised from the weight – the same rules as the PC program (Fills.cs). Used by the phone's demo mode. */
(function (root) {
  'use strict';
  const pad = (n) => String(n).padStart(2, '0');
  function iso(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  const R = (v) => Math.round(v * 1000) / 1000;
  const name = (c) => (c === '210' ? '210 L drum' : '20 L pail');

  // cfg: { containers: {target20, tol20, target210, tol210}, detect: {zeroBand, steadyBand, steadySeconds, minFillPct} }
  function createTracker(getCfg, getJob, onFill, onUpdate) {
    const win = [];
    let baseW = null, phase = 'idle', riseStart = null, current = null, lastSample = 0, lastW = 0, stable = false, lastId = 0;

    // a rise of at least this % of the selected container's fill weight is a fill; less = a container put on / taken off / tared
    function minFill() {
      const c = getCfg(), k = getJob().container === '210' ? '210' : '20';
      return Math.max(c.detect.steadyBand * 5, (k === '210' ? c.containers.target210 : c.containers.target20) * c.detect.minFillPct / 100);
    }
    const target = (c, k) => (k === '210' ? c.containers.target210 : c.containers.target20);
    const tol = (c, k) => (k === '210' ? c.containers.tol210 : c.containers.tol20);

    function classify(f) {
      const c = getCfg(), job = getJob();
      const chosen = job.container === '210' ? '210' : '20', other = chosen === '210' ? '20' : '210';
      f.container = chosen; f.flag = null;
      const tc = target(c, chosen), to = target(c, other);
      if (Math.abs(f.net - to) < Math.abs(f.net - tc) && Math.abs(f.net - tc) > tc * 0.4) {
        f.container = other;
        f.flag = name(other) + ' by weight (' + name(chosen) + ' was selected)';
      }
      f.target = R(target(c, f.container)); f.tol = R(tol(c, f.container));
      f.status = f.net < f.target - f.tol ? 'under' : f.net > f.target + f.tol ? 'over' : 'ok';
    }

    function nextId(now) { let id = now; if (id <= lastId) id = lastId + 1; lastId = id; return id; }

    function sample(now, w, motion) {
      const d = getCfg().detect;
      if (now - lastSample > 10000) win.length = 0;
      lastSample = now; lastW = w;
      win.push([now, w]);
      while (win.length && (now - win[0][0]) / 1000 > d.steadySeconds) win.shift();
      let lo = Infinity, hi = -Infinity;
      win.forEach((p) => { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); });
      const span = (now - win[0][0]) / 1000;
      stable = motion !== true && span >= d.steadySeconds * 0.75 && hi - lo <= d.steadyBand;

      if (!stable) {
        if (phase === 'idle' && baseW !== null && riseStart === null && w > baseW + Math.max(d.steadyBand * 3, 0.3)) riseStart = win[0][0];
        return;
      }
      const s = R((lo + hi) / 2);
      if (baseW === null) { baseW = s; return; }
      const mf = minFill();
      if (phase === 'idle') {
        const step = s - baseW;
        if (step >= mf) {
          const job = getJob();
          const start = riseStart !== null ? riseStart : now - d.steadySeconds * 1000;
          current = {
            id: nextId(now), start: iso(start), end: iso(now), container: job.container, product: job.product || '', batch: job.batch || '',
            before: R(baseW), after: s, net: R(s - baseW), source: 'weight', unit: 'kg', note: null, voided: false,
            seconds: Math.round(Math.max(0, (now - start) / 1000 - d.steadySeconds) * 10) / 10
          };
          classify(current);
          phase = 'full';
          if (onFill) onFill(current);
        } else if (Math.abs(step) > d.steadyBand) baseW = s;
        riseStart = null;
      } else {
        const gain = s - current.after;
        if (s < current.after - mf * 0.5) { phase = 'idle'; baseW = s; current = null; riseStart = null; }
        else if (gain > d.steadyBand * 2) {
          current.after = s; current.net = R(s - current.before); current.end = iso(now);
          classify(current);
          if (onUpdate) onUpdate(current);
        }
      }
    }

    function gap() { win.length = 0; stable = false; }

    function status(now) {
      const d = getCfg().detect;
      const fresh = (now - lastSample) < 4000;
      let st, sofar = 0;
      if (!fresh) st = 'nodata';
      else if (phase === 'full') { st = 'full'; sofar = current.net; }
      else if (baseW !== null && riseStart !== null && !stable && lastW - baseW > 0.3) { st = 'filling'; sofar = lastW - baseW; }
      else if (Math.abs(lastW) <= d.zeroBand) st = 'empty';
      else st = 'ready';
      let flow = null;
      if (st === 'filling' && win.length > 3) {
        const dt = (win[win.length - 1][0] - win[0][0]) / 1000;
        if (dt > 0.5) flow = Math.round((win[win.length - 1][1] - win[0][1]) / dt * 60 * 10) / 10;
      }
      return { state: st, sofar: R(sofar), baseWeight: baseW === null ? null : R(baseW), steady: stable, since: riseStart !== null ? iso(riseStart) : null, flowPerMin: flow, last: current };
    }

    return { sample, gap, status };
  }

  root.FillLogic = { createTracker, iso };
})(typeof window !== 'undefined' ? window : globalThis);
