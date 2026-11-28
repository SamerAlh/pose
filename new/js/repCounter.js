// js/repCounter.js
// Live repetition counter: counts every movement away from the start position and back while the frames arrive,
// for any exercise, so the count can be shown during the set. The timing engine (js/timing) analyses the whole
// recording afterwards and stays the reference; the Analysis view compares the two.
//
// How it counts. Each body side (shoulder, elbow, hip, knee and trunk angles) is counted on its own:
//   - the angles are cleaned: a jump faster than any exercise movement (a keypoint jumping elsewhere, left and right
//     mixed up) is held back, a running median removes single-frame glitches, a light low-pass the jitter;
//   - they are combined into one movement coordinate: their main direction of change over the last seconds (first
//     principal component), oriented so the start position is low (from where the set began);
//   - a rep is a swing out and back along it (zigzag rule): a turning point needs a swing of at least 15° (and six
//     times the coordinate's wobble while still), then a reversal of 35% of the typical swing, so hesitations and
//     noise do not make turning points; a turning point visited for less than 0.25 s is a glitch and is dropped;
//   - the rep is counted when its far turning point is confirmed, early on the way back.
// Reps of both sides that overlap in time are one rep (both sides moving together); separate in time they are
// separate reps (alternating sides), so a rep is always one single movement. A set ends after a rest at the start
// position (a hold at the far position does not end it); a lone movement (one bend or step) is not kept as a set.
// Bench (bench/counter-bench.js, synthetic): exact counts in every exercise scenario over 60 seeds, including
// alternating sides, double bounces, holds, 15–60 fps, dropouts and three sets; rare ±1–2 only with heavy glitches.
//
// Pure computation (no DOM): the same counter runs live, on a recording and in the bench.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function median(a) {
  const s = a.filter(isNum).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
}

export const COUNTER_DEFAULTS = {
  // angles counted together: one group per body side (the trunk belongs to both)
  sides: { left: ['AL', 'EL', 'HL', 'KL', 'TL'], right: ['AR', 'ER', 'HR', 'KR', 'TR'] },
  confMin: 0.3,      // angles with a lower keypoint confidence are dropped
  confUse: 0.4,      // an angle shapes the movement coordinate only when its median confidence reaches this
  maxSpeed: 1200,    // °/s, a jump between two frames faster than any exercise movement starts a glitch…
  jumpMin: 20,       // °, … when it is also larger than this
  jumpHold: 0.3,     // s, a glitch lasting longer is taken as a real change of level
  medianOf: 5,       // frames in the running median that removes single-frame glitches
  cutoffHz: 4,       // two one-pole low-pass stages (about 80 ms delay)
  maxHold: 0.5,      // s, a gap up to this long keeps the last value; after a longer one the angle starts afresh
  minMove: 4,        // °, an angle moving less over the window (5–95% range) is left out of the coordinate
  minSwing: 15,      // °, the smallest rep, along the movement coordinate…
  noiseFactor: 6,    // … and at least this many times the coordinate's wobble while the person is still
  minStep: 6,        // °, the smallest reversal ever taken as a turning point
  turnFrac: 0.35,    // a turning point needs a reversal of this share of the typical swing
  minHalf: 0.25,     // s, a turning point whose outer half is visited for less is a glitch, not a movement
  minCoherence: 0.5, // the coordinate must carry this share of the angles' variance (one movement, not noise)
  minRep: 0.35,      // s, the shortest time between two reps of one side
  rest: 8,           // s at the start position that end a set
  maxIdle: 20,       // s without a rep that end a set anyway (a long hold, or nobody in view)
  minSetReps: 2,     // a set with fewer reps is not kept
  axisEvery: 0.25,   // s between updates of the movement coordinate
  window: [6, 20],   // s, the coordinate comes from the last 2.5 typical reps, within this range
  keep: 20,          // s of cleaned angles kept per side
};

// Glitch gate, running median, then two one-pole low-pass stages; time-aware, so an uneven frame rate is handled.
// Glitch gate: a jump between two frames faster than any exercise movement (a keypoint jumping elsewhere, left and
// right mixed up) holds the angle at its last value until a jump back ends the glitch, or until the new level has
// lasted jumpHold and is taken as real.
function createFilter(o) {
  let hist = [], s1 = NaN, s2 = NaN, lastValid = -Infinity, prev = NaN, prevT = -Infinity, glitch = null;
  const jumped = (v, t) => isNum(prev) && t - prevT <= o.maxHold
    && Math.abs(v - prev) > Math.max(o.jumpMin, o.maxSpeed * (t - prevT));
  return {
    reset() { hist = []; s1 = s2 = NaN; lastValid = -Infinity; prev = NaN; prevT = -Infinity; glitch = null; },
    /** Cleaned value at time t; `fresh` is false while a missing value is bridged with the last one. */
    push(t, v) {
      if (isNum(v)) {
        if (glitch) {
          if (jumped(v, t) && Math.sign(v - prev) !== glitch.sign) glitch = null;   // jumped back: over
          else if (t - glitch.t0 >= o.jumpHold) { glitch = null; hist = []; }       // lasted: a real new level
        } else if (jumped(v, t)) glitch = { t0: t, sign: Math.sign(v - prev) };
        prev = v;
        prevT = t;
        if (glitch) v = NaN;
      }
      if (!isNum(v)) return { v: t - lastValid <= o.maxHold ? s2 : NaN, fresh: false };
      const dt = t - lastValid;
      if (!(dt <= o.maxHold)) { hist = []; s1 = s2 = NaN; }
      lastValid = t;
      hist.push(v);
      if (hist.length > o.medianOf) hist.shift();
      const m = median(hist);
      if (!isNum(s2)) {
        // start from the median of a few frames, not from one possibly noisy frame
        if (hist.length < Math.min(3, o.medianOf)) return { v: NaN, fresh: false };
        s1 = s2 = m;
      } else {
        const a = 1 - Math.exp(-2 * Math.PI * o.cutoffHz * dt);
        s1 += a * (m - s1);
        s2 += a * (s1 - s2);
      }
      return { v: s2, fresh: true };
    },
  };
}

// One body side: cleaned angles, the movement coordinate and the zigzag of its turning points.
function createSide(keys, o) {
  const C = keys.length, filters = keys.map(() => createFilter(o));
  let buf = [], next = 0, lastT = -Infinity;
  let axis = null, lastU = null, version = 0, axisT = -Infinity;
  // tp: last turning point (a frame of buf), tpKind −1 start side / +1 far side; low: last start-side point;
  // rest: the position when this set's counting began, which sets the direction until the first rep
  let tp = null, tpKind = -1, low = null, rest = null, fresh = true, swings = [], fars = [];
  let wobble = 0;   // robust SD of the coordinate while still (keypoint jitter, sway), measured at rest only

  function project(y) {
    if (!axis) return NaN;
    let p = 0, miss = 0;
    for (let c = 0; c < C; c++) {
      const u = axis.u[c];
      if (!u) continue;
      if (y[c] === y[c]) p += u * (y[c] - axis.mu[c]); else miss += u * u;
    }
    return miss > 0.3 ? NaN : p;
  }
  // projection of a frame, cached until the coordinate changes; NaN for a frame dropped as a glitch
  const pOf = (s) => {
    if (s.bad) return NaN;
    if (s.v !== version) { s.v = version; s.p = project(s.y); }
    return s.p;
  };
  const indexOf = (k) => k - buf[0].k;

  // typical time between reps of this side (s)
  function interval() {
    const m = median(fars.slice(1).map((t, i) => t - fars[i]).slice(-5));
    return isNum(m) ? m : 3;
  }

  // Typical swing: the median of the last swings; for the turning-point threshold (`recent`) never more than the
  // range of the last 1.5 reps, so it follows smaller reps quickly (after a big unrelated movement, with fatigue).
  function typicalSwing(t, recent = true) {
    const med = median(swings);
    if (isNum(med) && !recent) return med;
    const from = t - Math.max(3, 1.5 * interval());
    let lo = Infinity, hi = -Infinity;
    for (let i = buf.length - 1; i >= 0 && buf[i].t >= from; i--) {
      const p = pOf(buf[i]);
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    const range = hi > lo ? hi - lo : 0;
    return isNum(med) ? Math.min(med, range) : range;
  }

  // Movement coordinate: first principal component of the moving, well-seen angles over the window.
  function updateAxis(t) {
    const W = Math.min(o.window[1], Math.max(o.window[0], 2.5 * interval()));
    let i0 = buf.length;
    while (i0 > 0 && buf[i0 - 1].t >= t - W) i0--;
    const n = buf.length - i0;
    if (n < 10 || t - buf[i0].t < 1) return;   // at least a second of data
    const used = new Uint8Array(C), mu = new Float64Array(C);
    for (let c = 0; c < C; c++) {
      const vals = [], confs = [];
      for (let i = i0; i < buf.length; i++) {
        if (buf[i].y[c] === buf[i].y[c]) { vals.push(buf[i].y[c]); confs.push(buf[i].c[c]); }
      }
      if (vals.length < 0.6 * n || median(confs) < o.confUse) continue;
      vals.sort((a, b) => a - b);
      const q = (f) => vals[Math.round(f * (vals.length - 1))];
      if (q(0.95) - q(0.05) < o.minMove) continue;
      used[c] = 1;
      mu[c] = vals.reduce((a, b) => a + b, 0) / vals.length;
    }
    if (!used.some(Boolean)) return;   // nothing moves (rest or a hold): keep the coordinate as it is
    const S = Array.from({ length: C }, () => new Float64Array(C)), N = Array.from({ length: C }, () => new Float64Array(C));
    for (let i = i0; i < buf.length; i++) {
      const y = buf[i].y;
      for (let a = 0; a < C; a++) {
        if (!used[a] || !(y[a] === y[a])) continue;
        const da = y[a] - mu[a];
        for (let b = a; b < C; b++) if (used[b] && y[b] === y[b]) { S[a][b] += da * (y[b] - mu[b]); N[a][b]++; }
      }
    }
    for (let a = 0; a < C; a++) for (let b = a; b < C; b++) S[b][a] = S[a][b] = N[a][b] ? S[a][b] / N[a][b] : 0;
    let u = Float64Array.from(S, (row, c) => (used[c] ? Math.sqrt(row[c]) : 0));
    let lambda = 0;
    for (let it = 0; it < 60; it++) {
      const v = new Float64Array(C);
      for (let a = 0; a < C; a++) for (let b = 0; b < C; b++) v[a] += S[a][b] * u[b];
      lambda = Math.hypot(...v);
      if (!(lambda > 0)) return;
      u = v.map((x) => x / lambda);
    }
    let trace = 0;
    for (let c = 0; c < C; c++) trace += S[c][c];
    // Direction: the start position is low. Until this side's second rep it is where the set began (a stray first
    // rep cannot fix a wrong direction); after that the same movement keeps its direction, and a new movement takes
    // it from the last start-side turning point.
    let flip = false;
    const same = lastU ? u.reduce((s, x, c) => s + x * lastU[c], 0) : 0, ref = fars.length < 2 ? rest : low;
    if (fars.length >= 2 && Math.abs(same) >= 0.8) flip = same < 0;
    else if (ref) {
      let pr = 0;
      for (let c = 0; c < C; c++) if (used[c] && ref.y[c] === ref.y[c]) pr += u[c] * (ref.y[c] - mu[c]);
      flip = pr > 0;
    }
    if (flip) u = u.map((x) => -x);
    axis = { u, mu, used, coherence: trace > 0 ? lambda / trace : 0 };
    lastU = u;
    version++;
    // before the first rep the start side is where the set began, unless the movement went below it
    if (fresh && tpKind < 0 && tp && rest && pOf(rest) < pOf(tp)) tp = low = rest;
    // While the person is still (the last 3 s move less than a rep): how much the coordinate wobbles, and, on the
    // start side, the start position is the present one (an old extreme frame is no base for the next swing).
    const recent = [];
    for (let i = buf.length - 1; i >= 0 && buf[i].t >= t - 3; i--) if (isNum(pOf(buf[i]))) recent.push(buf[i]);
    const vals = recent.map(pOf);
    if (vals.length >= 20 && Math.max(...vals) - Math.min(...vals) < o.minSwing) {
      const last2 = vals.slice(0, Math.ceil((2 / 3) * vals.length)), m = median(last2);
      const sd = 1.4826 * median(last2.map((v) => Math.abs(v - m)));
      wobble = wobble ? 0.8 * wobble + 0.2 * sd : sd;
      const last1 = recent.slice(0, Math.ceil(vals.length / 3)), m1 = median(last1.map(pOf));
      if (tp && tpKind < 0 && Math.abs(m1 - pOf(tp)) < 0.5 * o.minSwing) {   // still at the start, not holding out
        tp = low = last1.reduce((a, s) => (Math.abs(pOf(s) - m1) < Math.abs(pOf(a) - m1) ? s : a));
      }
    }
  }

  // Zigzag on the movement coordinate; returns a rep when a far turning point is confirmed.
  function step(now) {
    if (!tp) { tp = low = rest = now; tpKind = -1; return null; }
    if (!axis) return null;
    const pNow = pOf(now), pTp = pOf(tp);
    if (!isNum(pNow)) return null;
    const dir = -tpKind;   // +1: heading out to the far point, −1: heading back to the start side
    if (!isNum(pTp) || dir * (pNow - pTp) < 0) {   // the turning point moves along while the movement continues
      tp = now;
      if (tpKind < 0) low = now;
      return null;
    }
    const iFrom = Math.max(0, indexOf(tp.k));
    let ext = null, pExt = pTp;
    for (let i = iFrom + 1; i < buf.length; i++) {
      const p = pOf(buf[i]);
      if (dir * (p - pExt) > 0) { ext = buf[i]; pExt = p; }
    }
    // a turning point needs a rep-sized swing, then a reversal of part of the typical swing
    const swing = dir * (pExt - pTp);
    if (!ext || swing < Math.max(o.minSwing, o.noiseFactor * wobble)) return null;
    const A = typicalSwing(now.t);
    if (dir * (pExt - pNow) < Math.max(o.minStep, o.turnFrac * A)) return null;
    if (axis.coherence < o.minCoherence) return null;   // no single movement stands out of the noise
    // time spent in the outer half of the swing: a visit shorter than a real movement is a glitch, dropped
    const half = pTp + dir * 0.5 * swing, iExt = indexOf(ext.k);
    let iA = iExt, iB = buf.length - 1;
    for (let i = iExt - 1; i > iFrom && !(dir * (pOf(buf[i]) - half) < 0); i--) iA = i;
    for (let i = iExt + 1; i < buf.length; i++) if (dir * (pOf(buf[i]) - half) < 0) { iB = i - 1; break; }
    const a = buf[iA].t, b = iB < buf.length - 1 ? buf[iB + 1].t : now.t;
    if (b - a < o.minHalf) {
      for (let i = iA; i <= iB; i++) buf[i].bad = true;
      return null;
    }
    // the extreme is a turning point
    const from = tp;
    tp = ext;
    tpKind = dir;
    swings.push(swing);
    if (swings.length > 4) swings.shift();
    if (dir < 0) { low = ext; return null; }   // back on the start side: the rep was counted at its far point
    if (fars.length && ext.t - fars[fars.length - 1] < o.minRep) return null;
    fresh = false;
    fars.push(ext.t);
    if (fars.length > 8) fars.shift();
    // the angle that drives the coordinate, with its values at the start and at the far point
    let main = -1;
    for (let c = 0; c < C; c++) if (axis.used[c] && (main < 0 || Math.abs(axis.u[c]) > Math.abs(axis.u[main]))) main = c;
    const confs = [];
    for (let i = iFrom; i <= iExt; i++) confs.push(buf[i].c[main]);
    return {
      t: now.t, tFar: ext.t, tStart: from.t, span: [a, Math.max(b, a + 0.05)],
      swing, size: A > 0 ? swing / A : 1, key: keys[main], from: from.y[main], to: ext.y[main], conf: median(confs),
    };
  }

  function restart(keepS) {
    while (buf.length && buf[0].t < lastT - keepS) buf.shift();
    axis = lastU = null;
    version++;
    axisT = -Infinity;
    tp = low = rest = null;
    tpKind = -1;
    fresh = true;
    swings = [];
    fars = [];
  }

  return {
    push(t, angles, conf) {
      if (!(t > lastT)) return null;
      lastT = t;
      const y = new Float64Array(C), cc = new Float32Array(C);
      let freshAny = false;
      for (let c = 0; c < C; c++) {
        const v = angles?.[keys[c]], q = conf?.[keys[c]];
        const ok = isNum(v) && !(q < o.confMin);
        const r = filters[c].push(t, ok ? v : NaN);
        y[c] = r.v;
        cc[c] = ok ? (isNum(q) ? q : 1) : 0;
        freshAny ||= r.fresh;
      }
      if (!freshAny) return null;   // nothing measured in this frame
      const s = { k: next++, t, y, c: cc, p: NaN, v: -1 };
      buf.push(s);
      while (buf[0].t < t - o.keep) buf.shift();
      if (t - axisT >= o.axisEvery) { axisT = t; updateAxis(t); }
      return step(s);
    },
    // how far out the side is now, as a share of its typical swing (0 at the start position)
    away() {
      if (!axis || !low || !buf.length || !fars.length) return 0;   // only a side with a rep in this set can hold
      const A = typicalSwing(lastT, false), p = pOf(buf[buf.length - 1]), p0 = pOf(low);
      return A >= o.minSwing && isNum(p) && isNum(p0) ? (p - p0) / A : 0;
    },
    // a new set: the coordinate and the turning points start over from the present position
    restart: () => restart(1),
    reset() {
      filters.forEach((f) => f.reset());
      buf = [];
      lastT = -Infinity;
      wobble = 0;
      restart(0);
    },
  };
}

/**
 * Counter fed frame by frame: push(t, angles, conf) with t in seconds (the frame's own time), angles as
 * { AL, AR, … } in degrees (null when nobody was detected) and conf as { AL: score, … } (optional).
 * push returns the new rep when one is counted, else null.
 */
export function createRepCounter(options = {}) {
  const o = { ...COUNTER_DEFAULTS, ...options };
  const sides = Object.entries(o.sides).map(([name, keys]) => ({ name, side: createSide(keys, o) }));
  let sets = [], cur = [], lastT = -Infinity;

  // A side's rep that overlaps a rep already counted on the other side is the same rep.
  function merge(name, ev) {
    for (let i = cur.length - 1; i >= Math.max(0, cur.length - 2); i--) {
      const r = cur[i];
      if (r.sides.includes(name)) continue;
      const overlap = Math.min(r.span[1], ev.span[1]) - Math.max(r.span[0], ev.span[0]);
      if (overlap > 0.3 * Math.min(r.span[1] - r.span[0], ev.span[1] - ev.span[0])) {
        r.sides.push(name);
        r.span = [Math.min(r.span[0], ev.span[0]), Math.max(r.span[1], ev.span[1])];
        r.swing = Math.max(r.swing, ev.swing);
        // the details come from the better-seen side
        if (ev.conf > r.conf) Object.assign(r, { key: ev.key, from: ev.from, to: ev.to, conf: ev.conf });
        return null;
      }
    }
    // a first "rep" far smaller than the second was a stray movement or noise before the set: replaced
    if (cur.length === 1 && cur[0].swing < 0.3 * ev.swing) cur.pop();
    const prev = cur[cur.length - 1];
    const rep = {
      n: cur.length + 1, set: sets.length + 1, t: ev.t, tFar: ev.tFar, tStart: ev.tStart, span: ev.span.slice(),
      sides: [name], key: ev.key, from: ev.from, to: ev.to, conf: ev.conf, size: ev.size, swing: ev.swing,
      duration: prev ? ev.tFar - prev.tFar : NaN,
    };
    cur.push(rep);
    return rep;
  }

  function endSet() {
    if (cur.length >= o.minSetReps) sets.push(cur);
    cur = [];
    for (const s of sides) s.side.restart();
  }

  function reset() {
    sets = [];
    cur = [];
    lastT = -Infinity;
    for (const s of sides) s.side.reset();
  }

  return {
    push(t, angles = null, conf = null) {
      if (!isNum(t)) return null;
      if (t < lastT - 0.5) reset();   // time jumped back (a looped video): start over
      if (!(t > lastT)) return null;
      lastT = t;
      let rep = null;
      if (angles) {
        for (const s of sides) {
          const ev = s.side.push(t, angles, conf);
          if (ev) rep = merge(s.name, ev) ?? rep;
        }
      }
      if (cur.length) {
        const idle = t - cur[cur.length - 1].t;
        // a hold at the far position does not end the set
        if ((idle >= o.rest && !sides.some((s) => s.side.away() > 0.5)) || idle >= o.maxIdle) endSet();
      }
      return rep;
    },
    /** End of the data: the current set is closed (kept when long enough). */
    finish() { if (cur.length) endSet(); },
    reset,
    /** What the live display needs: the current set, its reps per side, the counts of earlier sets. */
    state() {
      const only = (name) => cur.filter((r) => r.sides.length === 1 && r.sides[0] === name).length;
      return {
        set: sets.length + 1, count: cur.length, last: cur[cur.length - 1] ?? null,
        bySide: Object.fromEntries(sides.map((s) => [s.name, only(s.name)])),
        done: sets.map((s) => s.length),
      };
    },
    /** All kept sets, including the current one when it is long enough. */
    summary() {
      const all = [...sets, ...(cur.length >= o.minSetReps ? [cur] : [])];
      return {
        total: all.reduce((a, s) => a + s.length, 0),
        sets: all.map((reps) => ({
          start: reps[0].tStart, end: reps[reps.length - 1].t, count: reps.length,
          reps: reps.map((r) => ({ t: r.tFar, sides: r.sides, joint: r.key, from: r.from, to: r.to, size: r.size })),
        })),
      };
    },
  };
}

/** The counter run over recorded rows ({ t, AL…TR [, AL_conf…] }), exactly as it runs live. */
export function countReps(rows, options = {}) {
  const counter = createRepCounter(options);
  const keys = [...new Set(Object.values(options.sides ?? COUNTER_DEFAULTS.sides).flat())];
  for (const r of rows) {
    const conf = {};
    for (const k of keys) if (isNum(r[`${k}_conf`])) conf[k] = r[`${k}_conf`];
    counter.push(r.t, keys.some((k) => isNum(r[k])) ? r : null, conf);
  }
  counter.finish();
  return counter.summary();
}
