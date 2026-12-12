// js/exerciseLibrary.js
// Common exercises the app can name by itself, the first time it sees them. Each one is described the way the rep
// counter sees a movement (repCounter.js fingerprint): how much each joint's angle changes from the start to the far
// position (D, in degrees: shoulder elevation A, elbow flexion E, hip flexion H, knee flexion K, trunk tilt T), the
// posture at the start (upright or lying, from the trunk), start angles where they tell two exercises apart (seated
// knees bent, arms overhead) and which way the body goes.
// A match is only ever a suggestion ("Squat?"): the person confirms it with one tap, and from then on the app knows
// their own way of doing it (trainingLog.js keeps their fingerprints). The values are typical ones, not measured on
// people: bench/library-bench.js checks that the entries are told apart from each other, not that they fit everyone.
// No DOM.

const JOINTS = ['A', 'E', 'H', 'K', 'T'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// free: joints that may do anything (the arms in a squat: forward, on the hips, holding a bar) and are not compared
const ARMS = ['A', 'E'];
export const EXERCISES = [
  { name: 'Squat', dir: 'down', posture: 'upright', D: { K: 95, H: 85, T: 30 }, start: { K: [0, 45] }, free: ARMS },
  { name: 'Lunge', dir: 'down', posture: 'upright', D: { K: 88, H: 40, T: 6 }, start: { K: [0, 45] }, free: ARMS },
  { name: 'Deadlift', dir: 'down', posture: 'upright', D: { H: 80, T: 62, K: 25 }, start: { K: [0, 45] }, free: ARMS },
  { name: 'Sit-to-stand', dir: 'up', posture: 'upright', D: { K: -85, H: -75 }, start: { K: [60, 140], H: [50, 140] }, free: ARMS },
  { name: 'Knee extension', dir: 'up', posture: 'upright', D: { K: -80 }, start: { K: [60, 140] }, free: ARMS },
  { name: 'Leg raise', dir: 'up', posture: 'upright', D: { H: 45 }, start: { K: [0, 45] }, free: ARMS },
  // standing on one leg: the other knee bends (the heel to the buttock), or the knee comes up (marching)
  { name: 'Knee curl', dir: 'up', posture: 'upright', D: { K: 95, H: 5 }, start: { K: [0, 45] }, free: ARMS },
  { name: 'Knee raise', dir: 'up', posture: 'upright', D: { H: 90, K: 90 }, start: { K: [0, 45] }, free: ARMS },
  { name: 'Arm raise', dir: 'up', posture: 'upright', D: { A: 110 }, start: { A: [0, 60] } },
  { name: 'Shoulder press', dir: 'up', posture: 'upright', D: { A: 80, E: -80 }, start: { E: [60, 160] } },
  { name: 'Biceps curl', dir: 'up', posture: 'upright', D: { E: 120, A: 8 }, start: { E: [0, 50] } },
  { name: 'Triceps extension', dir: null, posture: 'upright', D: { E: -100 }, start: { E: [70, 170] } },
  { name: 'Row', dir: null, posture: null, D: { E: 80, A: -45 }, start: { A: [20, 125] } },
  { name: 'Pull-down', dir: 'down', posture: 'upright', D: { E: 115, A: -100 }, start: { A: [125, 180] } },
  { name: 'Push-up', dir: 'down', posture: 'lying', D: { E: 85, A: 30 } },
  { name: 'Glute bridge', dir: 'up', posture: 'lying', D: { H: -50 }, start: { K: [50, 150] } },
  { name: 'Straight leg raise', dir: 'up', posture: 'lying', D: { H: 65 }, start: { K: [0, 40] } },
  { name: 'Heel slide', dir: null, posture: 'lying', D: { K: 90, H: 50 }, start: { K: [0, 40] } },
];

const UPRIGHT_MAX = 40, LYING_MIN = 55;   // °, trunk tilt at the start
export const SUGGEST_MIN = 0.9;           // how alike a movement must be to be suggested
const MARGIN = 0.03;                      // and how much more alike than the next exercise

/** How alike a movement (fingerprint { S, F, D } by joint) is to a library entry: 0…1 (0: it cannot be it). */
export function alike(fp, entry, dir = null) {
  const T = fp?.S?.T;
  if (entry.posture === 'upright' && isNum(T) && T > UPRIGHT_MAX) return 0;
  if (entry.posture === 'lying' && isNum(T) && T < LYING_MIN) return 0;
  for (const [j, [lo, hi]] of Object.entries(entry.start ?? {})) {
    const s = fp?.S?.[j];
    if (isNum(s) && (s < lo || s > hi)) return 0;
  }
  let dot = 0, nf = 0, ne = 0, seen = 0;
  for (const j of JOINTS) {
    if (entry.free?.includes(j)) continue;
    const x = fp?.D?.[j], y = entry.D[j] ?? 0;
    if (!isNum(x)) { if (Math.abs(y) >= 30) return 0; continue; }   // a main joint of the exercise was not seen
    dot += x * y; nf += x * x; ne += y * y; seen++;
  }
  if (seen < 3 || !(nf > 0) || !(ne > 0)) return 0;
  const ratio = Math.sqrt(nf / ne);
  if (ratio < 0.45 || ratio > 2) return 0;
  const cos = dot / Math.sqrt(nf * ne);
  return Math.max(0, dir && entry.dir && dir !== entry.dir ? 0.95 * cos : cos);
}

/**
 * The library exercise a movement looks like: { name, score }, or null when none is alike enough or two are about
 * as alike (then the person names it).
 */
export function suggestExercise(fp, dir = null) {
  const ranked = EXERCISES.map((e) => ({ name: e.name, score: alike(fp, e, dir) })).sort((a, b) => b.score - a.score);
  const [best, next] = ranked;
  return best.score >= SUGGEST_MIN && best.score - (next?.score ?? 0) >= MARGIN ? best : null;
}
