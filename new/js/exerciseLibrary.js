// js/exerciseLibrary.js
// Common exercises the app can name by itself, the first time it sees them. Each one is described the way the rep
// counter sees a movement (repCounter.js fingerprint): how much each joint's angle changes from the start to the far
// position (D, in degrees: shoulder elevation A, elbow flexion E, hip flexion H, knee flexion K, trunk tilt T), the
// posture at the start (upright or lying, from the trunk), start and far angles where they tell two exercises apart
// (seated knees bent, arms overhead, a deep squat), the range a joint's change must stay in where proportions alone do
// not tell them apart (the trunk leaning in a squat, not in a lunge) and which way the body goes.
// A match is only ever a suggestion ("Squat?"): the person confirms it with one tap, and from then on the app knows
// their own way of doing it (trainingLog.js keeps their fingerprints). So a wrong name is worse than none: a movement
// that fits two exercises about as well gets none.
// Where the values come from. The ten exercises of MM-Fit (bench/real-bench.js: squat, lunge, push-up, sit-up,
// shoulder press, row, triceps extension, biceps curl, lateral raise, jumping jack) were set from the fingerprints of
// its many filmed sets (dev split, about 30 sets of 10 people each: the middle of their spread, the ranges wide around
// it), then widened where the Mendeley multi-view clips (bench/real-bench.js --data=mendeley7: other people, filmed from
// the front, the side and the diagonal) showed the same exercise's angles in other views; the bench press, burpee,
// deadlift, glute bridge and pull-down from a few instruction clips (bench/stock-bench.js) with anatomy; the pull-up,
// kettlebell swing, sit-to-stand, knee and leg exercises from anatomy only (no recording yet).
// bench/library-bench.js checks that the entries are told apart from each other.
// No DOM.

const JOINTS = ['A', 'E', 'H', 'K', 'T'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// free: joints that may do anything (the arms in a squat: forward, on the hips, holding a bar) and are not compared
const ARMS = ['A', 'E'];
// loose: joints that may shift by this much without counting against the match (seated with weights, people lean
// forward at the bottom and sit up straight at the top: the trunk and hips move 20–35° in MM-Fit's presses and raises)
const SEATED = { H: 40, T: 40 };
// either: the counter may take either end of the movement as its start (where the set began: lying down before a
// push-up, the weights overhead before a press), so the movement is also read backwards (MM-Fit: a fifth to two thirds
// of the sets of these exercises began at the far end)
export const EXERCISES = [
  // standing, legs
  // a squat leans the trunk forward (MM-Fit: 14–36°); one with the trunk upright (a front squat) goes deep in both hips
  // and knees, deeper than a lunge, whose back hip stays straight; a set may start at the bottom (Mendeley: one person
  // in all three views); the arms come forward or up at least once (MM-Fit: every squat), and with them hanging at the
  // sides all the way it may as well be a lunge or a deadlift with the weights in the hands (MM-Fit and stock lunges,
  // a racked deadlift), so then no name
  { name: 'Squat', dir: 'down', posture: 'upright', D: { K: 100, H: 85, T: 20 }, start: { K: [0, 45] }, move: { T: [10, 70] }, once: { A: [23, 180] }, free: ARMS, either: true },
  { name: 'Squat', dir: 'down', posture: 'upright', D: { K: 130, H: 115, T: 5 }, start: { K: [0, 45] }, move: { K: [110, 180], H: [90, 180], T: [-20, 20] }, once: { A: [23, 180] }, free: ARMS, either: true },
  // a lunge keeps the trunk upright (MM-Fit: −1…11°); seen on both legs, the front hip bends and the back one stays
  // straight (hips 54°, knees 85°); seen on the back leg only, the knee alone bends, like a knee curl, but the body goes
  // down (a knee curl lifts the foot); the knee bends at least 50° (MM-Fit: 52–154°); the elbows stay about as they
  // are (MM-Fit: within 23°), so an arm exercise with some leg movement is not one
  { name: 'Lunge', dir: ['down', 'side'], posture: 'upright', D: { K: 85, H: 55, T: 4 }, start: { K: [0, 45], H: [0, 45] }, far: { K: [0, 130] }, move: { K: [50, 180], H: [25, 100], T: [-15, 12] }, free: ['A'], loose: { E: 40 } },
  { name: 'Lunge', dir: ['down', 'side'], posture: 'upright', D: { K: 85, H: 0, T: 4 }, start: { K: [0, 45], H: [0, 45] }, move: { K: [50, 180], H: [-25, 25], T: [-15, 12] }, free: ['A'], loose: { E: 40 }, either: true },
  // a hip hinge: the arms hang straight down (the elbows stay straight), so the shoulder angle opens as the trunk
  // leans, and the knees bend a little (a side bend filmed from the front tilts the trunk and hips alike with straight
  // knees); it starts from the floor as often as standing; a kettlebell swing hinges the same way but swings the arms
  // from forward to between the legs
  { name: 'Deadlift', dir: 'down', posture: 'upright', D: { H: 85, T: 60, K: 25, A: 40 }, start: { K: [0, 45] }, far: { T: [25, 85], H: [40, 125], K: [0, 75] }, move: { A: [10, 90], K: [10, 70] }, either: true },
  { name: 'Kettlebell swing', dir: 'down', posture: 'upright', D: { H: 85, T: 50, K: 35, A: -40 }, start: { K: [0, 45], T: [0, 25] }, far: { T: [25, 85], K: [0, 75] }, move: { A: [-120, -10] }, either: true },
  // from standing to the floor and back (a squat thrust, a sprawl, a burpee with a push-up): the trunk goes level
  { name: 'Burpee', dir: 'down', posture: null, D: { T: 90, H: 145, K: 75, A: 70 }, start: { T: [0, 30], K: [0, 45] }, far: { T: [85, 140], H: [100, 180] }, free: ['E'], either: true },
  // seated at chair height (knees and hips about 90°, the trunk upright, not leaning forward as at the bottom of a
  // squat); a squat started at its bottom with the trunk as upright looks alike, and then gets no name
  { name: 'Sit-to-stand', dir: 'up', posture: 'upright', D: { K: -85, H: -75 }, start: { K: [60, 115], H: [55, 120], T: [0, 20] }, free: ARMS },
  { name: 'Knee extension', dir: 'up', posture: 'upright', D: { K: -80 }, start: { K: [60, 140], H: [50, 140] }, free: ARMS },
  // the leg straight (the knee bends less than 20°): with the knee not seen (the feet cut off) it could be a knee raise,
  // so it must be seen
  { name: 'Leg raise', dir: 'up', posture: 'upright', D: { H: 45 }, start: { K: [0, 45], H: [0, 35] }, move: { K: [-20, 20] }, seen: ['K'], free: ['E'], loose: { A: 40 } },
  // standing on one leg: the other knee bends (the heel to the buttock), or the knee comes up (marching)
  { name: 'Knee curl', dir: ['up', 'side'], posture: 'upright', D: { K: 95, H: 5 }, start: { K: [0, 45], H: [0, 35] }, free: ARMS },
  { name: 'Knee raise', dir: 'up', posture: 'upright', D: { H: 90, K: 90 }, start: { K: [0, 45] }, move: { T: [-15, 15] }, free: ARMS },
  // arms, standing or seated
  // arms up sideways or forward (a lateral raise, a front raise: from the front they look alike), the legs still; a
  // jumping jack also spreads the legs (MM-Fit: hips 14–48°)
  { name: 'Arm raise', dir: 'up', posture: 'upright', D: { A: 100 }, start: { A: [0, 60] }, far: { A: [75, 180] }, move: { H: [-60, 10] }, loose: { ...SEATED, E: 40 }, either: true },
  { name: 'Jumping jack', dir: 'up', posture: 'upright', D: { A: 95, H: 28, E: 20 }, start: { A: [0, 60], H: [0, 35] }, move: { H: [10, 70], T: [-12, 12] }, either: true },
  // pressing up from the shoulders (MM-Fit: shoulders +79°, elbows −91°; from the front the shoulders open less, about
  // 35°; from the side the upper arm starts down, 150°), the elbows at the start no higher than the shoulders (MM-Fit: at
  // most 102°, where an overhead triceps extension keeps them above, from 108°), against a pull-down: seated at a
  // machine, the elbows come down to the sides (the shoulder angle below 30°), and a pull-up: the same arms, but the
  // body goes up, not the hands down; read backwards, a press and a pull look alike, and then get no name
  { name: 'Shoulder press', dir: 'up', posture: 'upright', D: { A: 80, E: -90 }, start: { A: [0, 105], E: [60, 180] }, far: { A: [110, 180], E: [0, 80] }, move: { A: [25, 165] }, loose: SEATED, either: true },
  { name: 'Pull-down', dir: 'down', posture: 'upright', D: { A: -120, E: 100 }, start: { A: [120, 180], E: [0, 60], H: [45, 140] }, far: { A: [0, 30] }, loose: SEATED, either: true },
  { name: 'Pull-up', dir: 'up', posture: 'upright', D: { A: -120, E: 100 }, start: { A: [120, 180], E: [0, 60] }, far: { A: [0, 60] }, loose: { H: 30, K: 30 } },
  // the elbows bend all the way up (MM-Fit: to 146–178°), read either way round; or less where the forearm comes toward
  // the camera (Mendeley, from the front: 73–85°), read only from the straight arm hanging down (from the bent arm it
  // would be a push-down); seated or standing
  { name: 'Biceps curl', dir: 'up', posture: 'upright', D: { E: 140, A: 0 }, start: { A: [0, 60], E: [0, 60], T: [0, 25] }, far: { E: [115, 180] }, loose: SEATED, either: true },
  { name: 'Biceps curl', dir: 'up', posture: 'upright', D: { E: 100, A: 0 }, start: { A: [0, 40], E: [0, 40], T: [0, 25] }, far: { E: [60, 180] }, move: { E: [65, 180] }, loose: SEATED },
  // overhead (MM-Fit: the upper arms stay up, 105–180°, the elbows bend 68–132°; from the front about 40°), or the upper
  // arms down by the sides
  // (a push-down: from bent to straight, not further bent than about 110°, where a curl goes past 140°)
  { name: 'Triceps extension', dir: 'down', posture: 'upright', D: { E: 70, A: -15 }, start: { A: [95, 180], E: [0, 80] }, far: { A: [90, 180], E: [80, 180] }, move: { A: [-45, 30] }, loose: SEATED, either: true },
  { name: 'Triceps extension', dir: 'down', posture: 'upright', D: { E: -80 }, start: { A: [0, 60], E: [55, 110], T: [0, 25] }, far: { E: [0, 45] }, loose: SEATED },
  // bent forward (MM-Fit: trunk 47–55° from upright, hips 49–90°; Mendeley up to 110°), the elbow pulls up (78°), and
  // the trunk may rise with the pull (Mendeley: 20–60°); the elbow bend seen goes from about 30° (filmed from the front,
  // the forearm toward the camera) to 130° (size); the shoulder angle depends on the view, but the arm does not rise far
  // (a seated raise read backwards would)
  { name: 'Row', dir: 'up', posture: null, D: { E: 65 }, start: { T: [25, 115], H: [40, 140], K: [0, 65], A: [0, 100] }, move: { A: [-120, 60] }, size: [0.4, 2.2], free: ['A'], loose: { H: 60, K: 45, T: 60 }, either: true },
  // lying face down, the body straight (MM-Fit: hips and knees under 30°), the elbows bend (72°); or on the knees
  { name: 'Push-up', dir: 'down', posture: 'lying', D: { E: 80 }, start: { H: [0, 30], K: [0, 40], E: [0, 60] }, free: ['A'], either: true },
  { name: 'Push-up', dir: 'down', posture: 'lying', D: { E: 80 }, start: { H: [0, 30], K: [60, 130], E: [0, 60] }, free: ['A'], either: true },
  // the elbows hidden (the far arm, side-on): the upper arms go from under the shoulders to along the body
  { name: 'Push-up', dir: 'down', posture: 'lying', D: { A: -50 }, start: { H: [0, 30], K: [0, 40], A: [40, 100] }, far: { A: [0, 35] }, free: ['E'], either: true },
  // lying face up on a bench, the feet on the floor (the knees bent): the arms push up as in a push-up
  { name: 'Bench press', dir: 'down', posture: 'lying', D: { E: 90, A: -45 }, start: { H: [25, 170], K: [45, 150], E: [0, 70] }, either: true },
  // from lying with the knees bent to sitting up (MM-Fit: trunk −69°, hips +76°, sitting up to within 24° of upright)
  { name: 'Sit-up', dir: ['side', 'up'], posture: 'lying', D: { T: -70, H: 75 }, start: { K: [60, 130] }, far: { T: [0, 45] }, free: ARMS, either: true },
  { name: 'Glute bridge', dir: 'up', posture: 'lying', D: { H: -50, K: -20, T: 25 }, start: { K: [50, 150] }, free: ARMS },
  { name: 'Straight leg raise', dir: 'up', posture: 'lying', D: { H: 65 }, start: { K: [0, 40], T: [65, 120] }, loose: { A: 30, E: 30 } },
  { name: 'Heel slide', dir: null, posture: 'lying', D: { K: 90, H: 50 }, start: { K: [0, 40], A: [0, 60], T: [65, 120] } },
];

const UPRIGHT_MAX = 40, LYING_MIN = 55;   // °, trunk tilt at the start
export const SUGGEST_MIN = 0.9;           // how alike a movement must be to be suggested
const MARGIN = 0.03;                      // and how much more alike than the next exercise
const STILL = 8;                          // °, a joint the exercise does not move may wobble this much at no cost
const FLIP = { up: 'down', down: 'up' };

const outside = (range, v) => range && isNum(v) && (v < range[0] || v > range[1]);
const reversed = (fp) => ({ S: fp?.F ?? {}, F: fp?.S ?? {}, D: Object.fromEntries(JOINTS.map((j) => [j, -fp?.D?.[j]])) });

// how alike one reading of the movement (its start, far point, change and direction) is to the entry
function alikeAs(fp, entry, dir) {
  const T = fp?.S?.T;
  if (entry.posture === 'upright' && isNum(T) && T > UPRIGHT_MAX) return 0;
  if (entry.posture === 'lying' && isNum(T) && T < LYING_MIN) return 0;
  for (const j of JOINTS) {
    if (outside(entry.start?.[j], fp?.S?.[j]) || outside(entry.far?.[j], fp?.F?.[j]) || outside(entry.move?.[j], fp?.D?.[j])) return 0;
  }
  // a joint that tells the exercise apart while staying still (the straight knee of a leg raise) must be seen
  if (entry.seen?.some((j) => !isNum(fp?.D?.[j]))) return 0;
  let dot = 0, nf = 0, ne = 0, seen = 0;
  for (const j of JOINTS) {
    if (entry.free?.includes(j)) continue;
    let x = fp?.D?.[j];
    const y = entry.D[j] ?? 0;
    if (!isNum(x)) { if (Math.abs(y) >= 30) return 0; continue; }   // a main joint of the exercise was not seen
    seen++;
    // a joint the exercise hardly moves: its wobble (and a loose joint's shift) does not count
    if (Math.abs(y) < 15) x = Math.sign(x) * Math.max(0, Math.abs(x) - (entry.loose?.[j] ?? STILL));
    dot += x * y; nf += x * x; ne += y * y;
  }
  if (seen < 3 || !(nf > 0) || !(ne > 0)) return 0;
  // size: how much smaller or bigger than the entry's movement it may be (by default 0.45–2 times)
  const ratio = Math.sqrt(nf / ne), [small, big] = entry.size ?? [0.45, 2];
  if (ratio < small || ratio > big) return 0;
  const cos = dot / Math.sqrt(nf * ne);
  const dirs = entry.dir == null ? null : [].concat(entry.dir);
  // the other way (down where the exercise goes up) rules it out; sideways or not known costs a little
  const off = dir && dirs && !dirs.includes(dir) ? (dirs.includes(FLIP[dir]) ? 0.85 : 0.95) : 1;
  return Math.max(0, off * cos);
}

/** How alike a movement (fingerprint { S, F, D } by joint) is to a library entry: 0…1 (0: it cannot be it). */
export function alike(fp, entry, dir = null) {
  const direct = alikeAs(fp, entry, dir);
  return entry.either ? Math.max(direct, alikeAs(reversed(fp), entry, FLIP[dir] ?? dir)) : direct;
}

/**
 * The library exercise a movement looks like: { name, score }, or null when none is alike enough or two are about
 * as alike (then the person names it). library: the entries to choose from (EXERCISES_3D for true 3D angles).
 */
export function suggestExercise(fp, dir = null, library = EXERCISES) {
  const byName = new Map();
  for (const e of library) {
    const score = alike(fp, e, dir);
    if (score > (byName.get(e.name)?.score ?? -1)) byName.set(e.name, { name: e.name, score, unsure: unsure(fp, e) });
  }
  const ranked = [...byName.values()].sort((a, b) => b.score - a.score);
  const [best, next] = ranked;
  if (best.unsure) return null;
  return best.score >= SUGGEST_MIN && best.score - (next?.score ?? 0) >= MARGIN ? { name: best.name, score: best.score } : null;
}

// once: a joint the exercise brings into this range at one end at least (a squat's arms come forward or up); when it
// stays outside at both ends the movement still looks most like the exercise, but no name is given
function unsure(fp, entry) {
  return Object.entries(entry.once ?? {}).some(([j, r]) => outside(r, fp?.S?.[j]) && outside(r, fp?.F?.[j]));
}

// The same exercises for true 3D joint angles (js/angles3d.js, with the counter's COUNTER_3D preset): the 3D angles
// of a movement are not its angles in the picture, so the recorded exercises were set again from the 3D fingerprints
// of the same dev sets (MM-Fit, and the Mendeley clips in all three views and from three captures, bench/
// model3d-bench.js); the exercises not recorded keep their 2D values (anatomy, or a few instruction clips).
// What the 3D angles see differently (MM-Fit dev, 10th–90th percentile):
// - the elbow bends less: the forearm coming toward the camera is shortened in depth too (a curl to 71–89°, where the
//   picture shows 145–175°; a push-up 15–50°, an overhead triceps extension 32–85°)
// - the trunk leans less in a squat (0–18°) and, standing still, leans by itself (Mendeley from the front: 6–44°, the
//   depth between shoulders and hips), so a lean no longer tells a squat from a lunge, and a start upright is up to 35°
// - the hips open less with the legs spreading sideways (a jumping jack: 3–29°, in the picture 14–48°)
// - a front view hides the knees and hips more often (push-ups filmed head-on)
const same = (name) => EXERCISES.filter((e) => e.name === name);
export const EXERCISES_3D = [
  // a squat and a lunge bend the hips and knees alike (squat: hips 55–86°, knees 64–92°; lunge: 32–80°, 76–91°); what
  // tells them apart is the arms: they come forward or up in a squat (MM-Fit and Mendeley: at least 37° at one end, as
  // a counterweight or holding the weight in front) and hang in a lunge (at most 38°, holding the weights), and the
  // trunk stays upright in a lunge (at most 17° at the bottom, where a squat with the arms low leans 21–32°); a squat
  // with the arms hanging all the way gets no name
  { name: 'Squat', dir: 'down', posture: 'upright', D: { K: 75, H: 70, T: 10 }, start: { K: [0, 45] }, far: { A: [35, 180] }, move: { K: [40, 180], H: [40, 180], T: [-10, 70] }, free: ARMS, either: true },
  { name: 'Lunge', dir: ['down', 'side'], posture: 'upright', D: { K: 85, H: 55, T: 3 }, start: { K: [0, 45], H: [0, 45], A: [0, 40] }, far: { K: [0, 130], A: [0, 40], T: [-20, 20] }, move: { K: [50, 180], H: [15, 100], T: [-15, 12] }, free: ['A'], loose: { E: 40 }, either: true },
  { name: 'Lunge', dir: ['down', 'side'], posture: 'upright', D: { K: 85, H: 0, T: 3 }, start: { K: [0, 45], H: [0, 45], A: [0, 40] }, far: { A: [0, 40], T: [-20, 20] }, move: { K: [50, 180], H: [-25, 25], T: [-15, 12] }, free: ['A'], loose: { E: 40 }, either: true },
  ...same('Deadlift'),
  ...same('Kettlebell swing'),
  // the knees bend into the crouch (an upside-down 3D pose can swing the trunk past level with straight knees)
  ...same('Burpee').map((e) => ({ ...e, move: { ...e.move, K: [35, 180] } })),
  ...same('Sit-to-stand'),
  ...same('Knee extension'),
  ...same('Leg raise'),
  ...same('Knee curl'),
  ...same('Knee raise'),
  // seated, people lean back as the arms rise (hips −13…−3°); a jumping jack opens the hips at least 9° (MM-Fit: 3–29°;
  // one person's, 3° or less, look like an arm raise); between the two, no name
  { name: 'Arm raise', dir: 'up', posture: 'upright', D: { A: 100 }, start: { A: [0, 60] }, far: { A: [75, 180] }, move: { H: [-60, 2] }, loose: { ...SEATED, E: 40 }, either: true },
  { name: 'Jumping jack', dir: 'up', posture: 'upright', D: { A: 110, H: 15 }, start: { A: [0, 60], H: [0, 35] }, move: { H: [9, 70], T: [-12, 12] }, either: true },
  ...same('Shoulder press'),
  ...same('Pull-down'),
  ...same('Pull-up'),
  // the elbow bends 37–62° to 71–89° (Mendeley from the front: 36–94° to 53–111°), the upper arm comes forward a little
  // (1–31°), the trunk up to 35° from upright at the start (its lean standing still); read either way round, so a curl
  // begun with the arms bent and a push-down look alike, and then get no name
  { name: 'Biceps curl', dir: 'up', posture: 'upright', D: { E: 55, A: 15 }, start: { A: [0, 45], E: [0, 55], T: [0, 35] }, far: { E: [50, 180] }, move: { E: [30, 180] }, loose: SEATED, either: true },
  // overhead: the elbows bend 32–85°, from 18–42° to 65–116°
  { name: 'Triceps extension', dir: 'down', posture: 'upright', D: { E: 55 }, start: { A: [95, 180], E: [0, 60] }, far: { A: [90, 180], E: [60, 180] }, move: { A: [-45, 30] }, loose: SEATED, either: true },
  same('Triceps extension')[1],
  // bent forward less than in the picture (MM-Fit: trunk 18–47°, hips 18–85° at the start)
  { name: 'Row', dir: 'up', posture: null, D: { E: 65 }, start: { T: [15, 115], H: [25, 140], K: [0, 65], A: [0, 100] }, move: { A: [-120, 60] }, size: [0.4, 2.2], free: ['A'], loose: { H: 60, K: 45, T: 60 }, either: true },
  // the elbows bend less (MM-Fit: up to 60°; a few sets hardly at all, and then no name)
  ...same('Push-up').map((e) => (e.D.E ? { ...e, D: { E: 50 } } : e)),
  // told from a push-up by the bent knees, so they must be seen
  ...same('Bench press').map((e) => ({ ...e, seen: ['H', 'K'] })),
  ...same('Sit-up'),
  ...same('Glute bridge'),
  ...same('Straight leg raise'),
  ...same('Heel slide'),
];
