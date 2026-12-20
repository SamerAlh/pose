// js/cameraCoach.js
// The camera coach: what about the camera set-up keeps the app from counting or measuring the person, said in one
// plain sentence with its fix ("Step back: your feet are cut off"), before and during a set. Silent when the set-up is
// fine: a false alarm is worse than silence, people stop listening. js/quality.js describes every frame for the
// setup line (#setupMsg); this coach only speaks of what stops the count, so it asks which joints matter.
//
// What matters. The live counter (js/repCounter.js) counts on joint angles (shoulder A, elbow E, hip H, knee K,
// trunk T, each from three keypoints seen with a score above 0.3, as js/angles.js). A rep whose main joints are lost
// on both sides is judged on the joints seen only when those carry 60% of the movement (the counter's seenMin), else
// it is lost. So the joints that matter are the current exercise's moving joints (its reference fingerprint, while its
// reps go on), else the joints that move in the last seconds, else, before anything moves, every limb for a cut body.
// A joint hidden on one side but seen on the other is fine: side-on, the far leg of a squat is never needed.
// Problems, most important first (one advice at a time):
//   nobody  – no person found (fewer than 4 body keypoints seen);
//   cut     – keypoints a moving joint needs lie at or beyond an edge of the picture, unseen, in a fifth of the frames
//             (lost on both sides; at the picture's side edge one side is enough): which part (feet, hands, a side)
//             says what to do; before the counter knows the exercise, also a joint measured in less than half the
//             frames (feet cut off hide a knee curl's knee entirely);
//   small   – the body spans less than a fifth of the picture's shorter side: keypoints of a small person are unsure;
//   hidden  – the joints seen on either side carry less than 60% of the movement in a third of the frames (an arm
//             behind the body, wrists lost overhead side-on); before any exercise also a side with nothing seen
//             (every keypoint below 0.2) while the other side is seen clearly (turned away from the camera);
//   unsure  – even the better side's best keypoints score below 0.5. The cause is not known from the scores: the
//             light, motion blur, clothing, something in the way, a busy background. "More light" is said only when
//             the picture is measured dark (js/light.js: the frame's mean luma, median over the window, below 0.2);
//             else a sentence that names no single cause.
// Each problem is judged over the last 4 s of frames (so a part lost at every rep's far point counts, not only one lost
// all the time); an advice is shown once its problem has lasted 1.5 s and goes when it has been gone for 1 s.
// Measured by bench/camera-bench.js on real recordings and synthetic faults (see its header).
//
// Pure computation (no DOM): fed frame by frame, the same coach runs live and in the bench.

import { bodyYaw } from './quality.js';

const SIDES = ['left', 'right'];
const LIMB = ['A', 'E', 'H', 'K'];
const JOINTS = [...LIMB, 'T'];
// the keypoints behind each joint's angle (js/angles.js ANGLE_POINTS), per side
const POINTS = { A: ['elbow', 'shoulder', 'hip'], E: ['shoulder', 'elbow', 'wrist'], H: ['shoulder', 'hip', 'knee'], K: ['hip', 'knee', 'ankle'], T: ['shoulder', 'hip'] };
const PARTS = ['shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle'];
const BODY = SIDES.flatMap((s) => PARTS.map((p) => `${s}_${p}`));
// an unseen keypoint where its limb points: its parent plus the parent's segment, scaled (a shank about as long as
// the thigh, a forearm about 0.8 of the upper arm); beyond the picture it is cut by that edge
const REACH = { ankle: ['knee', 'hip', 1], wrist: ['elbow', 'shoulder', 0.8], knee: ['hip', 'shoulder', 0.9] };

export const COACH_DEFAULTS = {
  seen: 0.3,         // a keypoint is seen above this score (the angles' threshold, store.SCORE_THR)
  minSeen: 4,        // fewer body keypoints seen than this: nobody is there
  edge: 0.02,        // share of the picture's size: an unseen keypoint this close to an edge, or beyond it, is cut
  window: 4,         // s of frames judged together
  minFrames: 1,      // s of frames needed before anything is judged
  showAfter: 1.5,    // s a problem lasts before it is advised…
  clearAfter: 1,     // … and s it is gone before the advice goes
  nobodyShare: 0.7,  // share of the window with nobody found
  cutShare: 0.2,     // share of the window in which a joint that matters is cut on both sides (about its far points)
  small: 0.2,        // the body's extent (its height or width, the larger) as a share of the picture's shorter side,
                     // median: in pixels, what the pose model gets (720p: 144 px). MM-Fit's sit-ups lie at 0.25–0.4
                     // and count well; its standing people fill 0.6
  hiddenShare: 0.3,  // share of the window in which the joints seen carry too little of the movement…
  carried: 0.6,      // … less than this share (the counter's seenMin)
  sideGone: 0.8,     // before an exercise: a side with every keypoint below sideScore this share of the window…
  sideScore: 0.2,    // (the counter drops angles below 0.2 even on a side in view: nothing of that side can count)
  sideClear: 0.6,    // … while the other side scores this in the median (else the light is the cause: unsure)
  unsure: 0.5,       // the better side's keypoint score (upper quartile of its six), median over the window, below this
  dark: 0.2,         // the picture's mean luma (0–1, js/light.js), median of the window's readings, below this: dark.
                     // After the camera's own exposure a lit room gives about 0.3–0.6; below 0.2 is a dim picture
  rarely: 0.5,       // a joint measured in less than this share of the window may be moving unseen
  moving: 30,        // °, an angle moving this much over the window (10–90% range) moves, before an exercise is known
  mainShare: 0.3,    // a joint moving this share of the most moving one is a main joint (as the counter's judge)
  recentRep: 12,     // s, the counter's exercise stands for the movement until this long after its last rep (and in
                     // a rest after it, while nothing else moves)
  calm: 0.06,        // the person is still when no keypoint moved more than this share of the body's extent…
  calmFor: 0.6,      // … over this many seconds (an advice is spoken only then: not during a rep)
};

// The advices: what to do, and why (said together as one sentence: "Step back: your feet are cut off").
const TEXT = {
  nobody: ['Step into the picture', 'I cannot see you'],
  'cut-feet': ['Step back', 'your feet are cut off'],
  'cut-legs': ['Step back', 'your legs are cut off'],
  'cut-hands': ['Step back', 'your hands leave the picture'],
  'cut-head': ['Step back', 'your upper body is cut off'],
  'cut-side': ['Move to the middle of the picture', 'you are cut off at the side'],
  small: ['Come closer', 'you are too small in the picture'],
  'hidden-far': ['Turn a little towards the camera', 'your far side is hidden'],
  'hidden-arms': ['Turn a little towards the camera', 'your arms are hidden'],
  'hidden-arm': ['Turn a little towards the camera', 'your far arm is hidden'],
  'hidden-legs': ['Turn a little towards the camera', 'your legs are hidden'],
  'hidden-arms-front': ['Turn a little to the side', 'your arms are hidden'],
  'hidden-legs-front': ['Turn a little to the side', 'your legs are hidden'],
  // low keypoint scores: the light only when the picture is measured dark; else no single cause is claimed
  unsure: ['The camera sees you poorly', 'more light, a plainer background, or stand still a moment'],
  'unsure-dark': ['More light on you', 'the picture is dark'],
};
export const ADVICE_KEYS = Object.keys(TEXT);
const LEVEL = { nobody: 'bad', cut: 'bad', small: 'warn', hidden: 'bad', unsure: 'warn' };
const ORDER = ['nobody', 'cut', 'small', 'hidden', 'unsure'];

/** The advice for a key: { key, kind, level, text (one sentence), act (what to do), why }. */
export function adviceFor(key) {
  const [act, why] = TEXT[key];
  const kind = ORDER.find((k) => key === k || key.startsWith(`${k}-`));
  return { key, kind, level: LEVEL[kind], act, why, text: `${act}: ${why}` };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
function median(a) {
  const s = a.filter(isNum).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
}
function quantile(s, p) { return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))] : NaN; }

/** The joints that move, as weights (|change| per joint), from a counter fingerprint's D ({ A, E, H, K, T }). */
export function movingJoints(fp) {
  const w = {};
  for (const j of JOINTS) w[j] = isNum(fp?.D?.[j]) ? Math.abs(fp.D[j]) : 0;
  return w;
}

// What one frame shows: nobody, or which keypoints are seen and cut, which joint angles each side measures, the
// sides' median scores, the body's extent.
function frameFacts(pose, W, H, o) {
  const m = {};
  for (const k of pose?.keypoints ?? []) m[k.name] = k;
  const seen = (n) => (m[n]?.score ?? 0) > o.seen;
  if (BODY.filter(seen).length < o.minSeen) return { nobody: true };
  const mx = o.edge * W, my = o.edge * H;
  const edgeOf = (p, band) => (p.y >= H - band * my ? 'bottom' : p.y <= band * my ? 'top'
    : p.x <= band * mx ? 'left' : p.x >= W - band * mx ? 'right' : null);
  const cut = {};
  for (const n of BODY) {
    const k = m[n];
    if (!k || seen(n)) continue;
    let e = edgeOf(k, 1);
    const [side, part] = n.split('_'), r = REACH[part];
    if (!e && r && seen(`${side}_${r[0]}`) && seen(`${side}_${r[1]}`)) {
      const a = m[`${side}_${r[0]}`], b = m[`${side}_${r[1]}`];
      e = edgeOf({ x: a.x + r[2] * (a.x - b.x), y: a.y + r[2] * (a.y - b.y) }, 0);
    }
    if (e) cut[n] = e;
  }
  const use = {}, lostByCut = {};
  for (const s of SIDES) {
    use[s] = {}; lostByCut[s] = {};
    for (const j of JOINTS) {
      use[s][j] = POINTS[j].every((p) => seen(`${s}_${p}`));
      lostByCut[s][j] = !use[s][j] && POINTS[j].some((p) => cut[`${s}_${p}`]);
    }
  }
  // each side's score: the median of its six keypoints, and the upper quartile (parts hidden by the body itself, the legs
  // of a push-up seen from the front, do not make the light poor)
  const score = {}, upper = {};
  for (const s of SIDES) {
    const v = PARTS.map((p) => m[`${s}_${p}`]?.score ?? 0).sort((a, b) => a - b);
    score[s] = median(v);
    upper[s] = quantile(v, 0.75);
  }
  const pts = [...BODY, 'nose'].filter(seen).map((n) => m[n]);
  const xs = pts.map((k) => k.x), ys = pts.map((k) => k.y);
  const dx = Math.max(...xs) - Math.min(...xs), dy = Math.max(...ys) - Math.min(...ys);
  return {
    nobody: false, cut, use, lostByCut, score, best: Math.max(upper.left, upper.right),
    size: Math.max(dx, dy) / Math.min(W, H), extent: Math.max(dx, dy), yaw: bodyYaw(pose),
    sideGone: Object.fromEntries(SIDES.map((s) => [s, PARTS.every((p) => (m[`${s}_${p}`]?.score ?? 0) < o.sideScore)])),
    at: Object.fromEntries(pts.map((k) => [k.name, [k.x, k.y]])),
  };
}

/**
 * The coach, fed frame by frame: push(t, pose, width, height, { angles, fp, lastRep }) returns the advice to show
 * (adviceFor) or null. angles: this frame's joint angles ({ AL, AR, … }, js/angles.js), to see which joints move
 * before the counter knows an exercise; fp: the counter's current exercise fingerprint (state().fp), lastRep: the time
 * of its last counted rep; light: the picture's brightness { t, mean } (js/light.js), measured about once a second.
 * All optional: without them every limb matters for a cut and only a hidden side is told; without light, low
 * keypoint scores never get "More light".
 */
export function createCameraCoach(options = {}) {
  const o = { ...COACH_DEFAULTS, ...options };
  let frames = [], since = {}, gone = {}, shown = null, lastT = -Infinity, why = null, lights = [];

  function reset() { frames = []; since = {}; gone = {}; shown = null; lastT = -Infinity; why = null; lights = []; }

  // the joints that matter now, as weights: the exercise's while its reps go on, else what moves in the window; the
  // exercise's still in a rest (nothing moves), until another movement starts
  function weights(t, know) {
    if (know?.fp && t - (know.lastRep ?? -Infinity) <= o.recentRep) return { w: movingJoints(know.fp), from: 'exercise' };
    const seen = moved();
    return know?.fp && seen.from === 'none' ? { w: movingJoints(know.fp), from: 'exercise' } : seen;
  }
  function moved() {
    const w = {};
    let any = false;
    for (const j of JOINTS) {
      w[j] = 0;
      for (const S of ['L', 'R']) {
        const v = frames.map((f) => f.angles?.[`${j}${S}`]).filter(isNum).sort((a, b) => a - b);
        if (v.length < 5) continue;
        const range = quantile(v, 0.9) - quantile(v, 0.1);
        if (range >= o.moving) { w[j] = Math.max(w[j], range); any = true; }
      }
    }
    return any ? { w, from: 'movement' } : { w: null, from: 'none' };
  }

  // the problems found in the window now: { kind: key } for each kind that is there
  function judge(t, know) {
    const found = {}, n = frames.length;
    const people = frames.filter((f) => !f.nobody), share = (k) => k / n;
    why = { frames: n, nobody: share(n - people.length) };
    if (why.nobody >= o.nobodyShare) { found.nobody = 'nobody'; return found; }
    if (people.length < 3) return found;
    const { w, from } = weights(t, know);
    const big = w ? Math.max(...JOINTS.map((j) => w[j])) : 0;
    const main = w && big > 0 ? JOINTS.filter((j) => w[j] >= o.mainShare * big) : JOINTS;
    // a joint measured in less than half the window may move unseen (a knee curl with the feet cut off; a knee raise
    // whose knee is seen only up high): until the counter knows the exercise, it matters for a cut
    const never = JOINTS.filter((j) => people.filter((f) => f.use.left[j] || f.use.right[j]).length < o.rarely * people.length);
    const cutMain = from === 'exercise' ? main : [...new Set([...main, ...never])];
    why.from = from; why.main = main.join(''); why.cutMain = cutMain.join('');
    // cut: a joint that matters lost on both sides, by a cut on one of them at least; or lost on one side by the
    // picture's side edge (half the body beyond it, an arm raised out of it)
    const edges = {};
    let cutN = 0;
    const sideCut = (f, s, j) => !f.use[s][j] && POINTS[j].some((p) => ['left', 'right'].includes(f.cut[`${s}_${p}`]));
    for (const f of people) {
      const hit = cutMain.filter((j) => (!f.use.left[j] && !f.use.right[j] && (f.lostByCut.left[j] || f.lostByCut.right[j]))
        || SIDES.some((s) => sideCut(f, s, j)));
      if (!hit.length) continue;
      cutN++;
      for (const j of hit) for (const s of SIDES) for (const p of POINTS[j]) {
        const e = f.cut[`${s}_${p}`];
        if (e) edges[`${e}:${p}`] = (edges[`${e}:${p}`] ?? 0) + 1;
      }
    }
    why.cut = share(cutN);
    if (why.cut >= o.cutShare) found.cut = cutKey(edges);
    // small
    why.size = median(people.map((f) => f.size));
    if (why.size < o.small) found.small = 'small';
    // hidden: the joints seen carry too little of the movement
    if (w && big > 0) {
      const total = Math.hypot(...JOINTS.map((j) => w[j]));
      let hid = 0;
      const lostPart = {};
      for (const f of people) {
        const seenW = Math.hypot(...JOINTS.map((j) => (f.use.left[j] || f.use.right[j] ? w[j] : 0)));
        if (seenW >= o.carried * total) continue;
        hid++;
        for (const j of main) {
          if (f.use.left[j] || f.use.right[j]) continue;
          lostPart[j] = (lostPart[j] ?? 0) + 1;
        }
      }
      why.hidden = share(hid);
      if (why.hidden >= o.hiddenShare) {
        const arms = (lostPart.A ?? 0) + (lostPart.E ?? 0), legs = (lostPart.H ?? 0) + (lostPart.K ?? 0);
        // one side's joints seen most of the time, the other's hardly ever: the far side
        const seenShare = (s) => people.filter((f) => main.every((j) => f.use[s][j])).length / people.length;
        const far = Math.min(seenShare('left'), seenShare('right')) < 0.2 && Math.max(seenShare('left'), seenShare('right')) >= 0.5;
        const yaw = median(people.map((f) => f.yaw));
        const front = isNum(yaw) && yaw < 40 ? '-front' : '';
        found.hidden = arms >= legs ? (far && !front ? 'hidden-arm' : `hidden-arms${front}`) : `hidden-legs${front}`;
      }
    }
    // before an exercise: a whole side unseen (nothing of it could count) while the other is seen clearly
    if (!found.hidden && from !== 'exercise') {
      const gone = (a, b) => people.filter((f) => f.sideGone[a] && LIMB.filter((j) => f.use[b][j]).length >= 2).length;
      for (const [a, b] of [['left', 'right'], ['right', 'left']]) {
        if (share(gone(a, b)) >= o.sideGone && median(people.map((f) => f.score[b])) >= o.sideClear) found.hidden = 'hidden-far';
      }
    }
    // unsure keypoints
    why.best = median(people.map((f) => f.best));
    why.light = lights.length ? median(lights.map((l) => l.mean)) : NaN;
    if (why.best < o.unsure) found.unsure = why.light < o.dark ? 'unsure-dark' : 'unsure';
    return found;
  }

  // which part is cut, from the keypoints cut at which edge
  function cutKey(edges) {
    const top = Object.entries(edges).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'bottom:ankle';
    const [edge, part] = top.split(':');
    if (edge === 'left' || edge === 'right') return 'cut-side';
    if (part === 'wrist' || part === 'elbow') return 'cut-hands';
    if (edge === 'top') return 'cut-head';
    return part === 'ankle' ? (edges['bottom:knee'] ? 'cut-legs' : 'cut-feet') : 'cut-legs';
  }

  return {
    reset,
    push(t, pose, width, height, know = null) {
      if (t < lastT - 0.5) reset();   // time jumped back (a looped video): start over
      if (!(t > lastT)) return shown;
      lastT = t;
      const f = pose && width > 0 && height > 0 ? frameFacts(pose, width, height, o) : { nobody: true };
      f.t = t;
      f.angles = know?.angles ?? null;
      frames.push(f);
      while (frames.length && frames[0].t < t - o.window) frames.shift();
      // the picture's brightness, when measured (about once a second): only the window's readings
      const l = know?.light;
      if (isNum(l?.mean) && isNum(l.t) && !(lights.length && lights[lights.length - 1].t >= l.t)) lights.push({ t: l.t, mean: l.mean });
      while (lights.length && lights[0].t < t - o.window) lights.shift();
      if (t - frames[0].t < o.minFrames) return shown;
      const found = judge(t, know);
      // each kind's problem: since when it is there, since when it is gone
      for (const k of ORDER) {
        if (found[k]) { since[k] ??= t; gone[k] = null; } else { gone[k] ??= t; since[k] = null; }
      }
      const due = ORDER.find((k) => found[k] && t - since[k] >= o.showAfter);
      if (shown && (!found[shown.kind] && t - gone[shown.kind] >= o.clearAfter)) shown = null;
      if (due && (!shown || ORDER.indexOf(due) < ORDER.indexOf(shown.kind) || !found[shown.kind])) shown = adviceFor(found[due]);
      else if (shown && found[shown.kind] && found[shown.kind] !== shown.key) shown = adviceFor(found[shown.kind]);
      return shown;
    },
    /** The advice shown now (null: none). */
    advice: () => shown,
    /** The person still for calmFor seconds (or nobody there): a moment to speak without talking over a rep. */
    calm() {
      const recent = frames.filter((f) => f.t >= lastT - o.calmFor);
      if (!recent.length || lastT - recent[0].t < 0.8 * o.calmFor) return false;
      if (recent.every((f) => f.nobody)) return true;
      const people = recent.filter((f) => !f.nobody);
      if (people.length < recent.length) return false;
      const extent = median(people.map((f) => f.extent));
      for (const name of Object.keys(people[people.length - 1].at)) {
        const ps = people.map((f) => f.at[name]).filter(Boolean);
        if (ps.length < people.length) continue;
        const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
        if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) > o.calm * extent) return false;
      }
      return true;
    },
    /** The window's measures behind the last decision (for the bench). */
    explain: () => why,
  };
}
