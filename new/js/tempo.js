// js/tempo.js
// Tempo: what each phase of a rep is called, and how a rep compares with a target tempo set by the user.
// Phases are named by the way the body parts that move most go between the start and the far position: "down" then
// "up" when they go down first (a squat), "up" then "down" when they go up first (a curl, a raise), "out" and "back"
// when they move sideways (a row filmed from the side). A target is written like the usual tempo notation, in seconds:
// down · pause at the bottom · up · pause at the top (3-1-1-0: three seconds down, one at the bottom, one up, none at
// the top). For a squat the way down is the way out; for a curl it is the way back. For a sideways movement the way
// back counts as "down" (usually the lowering, or releasing, part) and the way out as "up".
// Used by the live display (repCounterUI.js) and the analysis view (analysis.js). No DOM.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const STORE_KEY = 'poseTracker.tempoTarget';

export const TEMPO_PARTS = ['down', 'bottom', 'up', 'top'];

/** The target set by the user ({ down, bottom, up, top } in s), or null when none is set. */
export function loadTarget() {
  try {
    const t = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return t && TEMPO_PARTS.some((k) => t[k] > 0) ? t : null;
  } catch {
    return null;
  }
}

/** Keep the target on this device (null clears it). */
export function saveTarget(t) {
  try {
    if (t) localStorage.setItem(STORE_KEY, JSON.stringify(t));
    else localStorage.removeItem(STORE_KEY);
  } catch { /* storage blocked: this session only */ }
}

/** "3-1-1-0" */
export const targetText = (t) => TEMPO_PARTS.map((k) => (isNum(t?.[k]) ? +t[k].toFixed(1) : 0)).join('-');

// body parts compared between the start and the far position
const PARTS = ['nose', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist',
  'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle'];

/**
 * Which way a movement goes from its start to its far position: 'down' or 'up' when the three body parts that move
 * most go down or up in the picture, 'side' when they move mostly sideways, null when it cannot be told (a small
 * movement, parts not seen). Poses are { keypoints: [{ name, x, y, score }] } in image pixels (y grows downwards).
 */
export function movementDirection(start, far, minScore = 0.3) {
  if (!start?.keypoints || !far?.keypoints) return null;
  const A = new Map(start.keypoints.map((k) => [k.name, k])), B = new Map(far.keypoints.map((k) => [k.name, k]));
  const moves = [];
  for (const name of PARTS) {
    const a = A.get(name), b = B.get(name);
    if (a && b && a.score >= minScore && b.score >= minScore) moves.push({ dx: b.x - a.x, dy: b.y - a.y });
  }
  if (moves.length < 4) return null;
  // the body's scale: shoulders to hips, else a third of the height of what is seen
  const mid = (p, l, r) => (p.get(l) && p.get(r) ? { x: (p.get(l).x + p.get(r).x) / 2, y: (p.get(l).y + p.get(r).y) / 2 } : null);
  const sh = mid(A, 'left_shoulder', 'right_shoulder'), hp = mid(A, 'left_hip', 'right_hip');
  const ys = start.keypoints.map((k) => k.y);
  const scale = sh && hp ? Math.hypot(sh.x - hp.x, sh.y - hp.y) : (Math.max(...ys) - Math.min(...ys)) / 3;
  moves.sort((p, q) => Math.hypot(q.dx, q.dy) - Math.hypot(p.dx, p.dy));
  const top = moves.slice(0, 3);
  const dx = top.reduce((s, m) => s + m.dx, 0) / top.length, dy = top.reduce((s, m) => s + m.dy, 0) / top.length;
  if (!(scale > 0) || Math.hypot(dx, dy) < 0.15 * scale) return null;
  if (Math.abs(dy) < 0.6 * Math.abs(dx)) return 'side';
  return dy > 0 ? 'down' : 'up';
}

/** The most common direction of a few reps (null when none could be told). */
export function usualDirection(list) {
  const n = new Map();
  for (const d of list) if (d) n.set(d, (n.get(d) ?? 0) + 1);
  let best = null;
  for (const [d, k] of n) if (!best || k > n.get(best)) best = d;
  return best;
}

/** Names of the phases and positions for a direction. */
export function phaseWords(dir) {
  if (dir === 'down') return { out: 'down', back: 'up', far: 'bottom', start: 'top' };
  if (dir === 'up') return { out: 'up', back: 'down', far: 'top', start: 'bottom' };
  return { out: 'out', back: 'back', far: 'far end', start: 'start' };
}

/**
 * A rep's phases in the target's terms, { down, bottom, up, top } in s (NaN when not known): the way out is the down
 * phase when the movement goes down first, else the up phase. timing: { out, hold, back, pauseBefore } (the pause
 * before the rep is the one at the start position).
 */
export function asTempo(timing, dir) {
  const { out, hold, back } = timing, pause = isNum(timing.pauseBefore) ? timing.pauseBefore : NaN;
  return dir === 'down'
    ? { down: out, bottom: hold, up: back, top: pause }
    : { down: back, bottom: pause, up: out, top: hold };
}

/**
 * The first part of a rep that missed the target, or null: a move clearly faster than its target (rushing, the usual
 * fault) or a pause clearly shorter. Slower than the target is not a fault. { part, value, target }
 */
export function tempoFault(tempo, target) {
  if (!target) return null;
  for (const part of TEMPO_PARTS) {
    const want = target[part], got = tempo[part];
    if (!(want > 0) || !isNum(got)) continue;
    const move = part === 'down' || part === 'up';
    if (got < want - Math.max(move ? 0.5 : 0.4, 0.25 * want)) return { part, value: got, target: want };
  }
  return null;
}

/** The words for a missed target ("Slower on the way down", "Hold 2 seconds at the top"). */
export function tempoCue(f, dir) {
  const side = dir !== 'down' && dir !== 'up';
  const secs = (v) => `${Math.round(v)} second${Math.round(v) === 1 ? '' : 's'}`;
  const where = (p) => (side ? (p === 'bottom' ? 'the start' : 'the far end') : `the ${p}`);
  switch (f.part) {
    case 'down': return side ? 'Slower on the way back' : 'Slower on the way down';
    case 'up': return side ? 'Slower on the way out' : 'Slower on the way up';
    default: return f.target >= 1.5 ? `Hold ${secs(f.target)} at ${where(f.part)}` : `Pause at ${where(f.part)}`;
  }
}

/**
 * "down 2.1 · hold 0.4 · up 1.2 s": a rep's phases in the order they happen, holds on the way included.
 * timing: { t0, t1, t2, t3, hold, mids: [{ t0, t1, dur, way }] } (repTiming).
 */
export function formatTiming(timing, words) {
  const parts = [];
  const way = (w, from, to) => {
    for (const m of (timing.mids ?? []).filter((x) => x.way === w)) {
      parts.push(`${words[w]} ${(m.t0 - from).toFixed(1)}`, `hold ${m.dur.toFixed(1)}`);
      from = m.t1;
    }
    parts.push(`${words[w]} ${(to - from).toFixed(1)}`);
  };
  way('out', timing.t0, timing.t1);
  if (timing.hold >= 0.2) parts.push(`hold ${timing.hold.toFixed(1)}`);
  way('back', timing.t2, timing.t3);
  return `${parts.join(' · ')} s`;
}
