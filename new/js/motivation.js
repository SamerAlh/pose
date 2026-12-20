// js/motivation.js
// What keeps a set going, from the person's own numbers only (the training log, trainingLog.js); nothing invented,
// and nothing at all for an exercise without history:
//   ghost    – their best set of this exercise, rep by rep: where its count was at the same moment of the set (a thin
//              second arc on the ring). Only sets whose rep times were kept (repAt, saved since 2026-12) and whose
//              count was not corrected by hand (a corrected set's rep times are incomplete);
//   pace     – this rep's time against their usual time per rep (the last workouts' sets of the exercise);
//   one more – said once a set: when the count reaches last time's count in this set, or is one short of a record;
//   record   – most reps in one set at this weight or heavier, over every earlier set (a lighter weight's reps are no
//              record); beating it gets a short celebration.
// Counts, times and weights only: degrees are never compared here. Pure (no DOM, no storage).

import { toKg } from './trainingLog.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => {
  const s = a.filter(isNum).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};

/** A set's rep times as kept (s, each rep's far point from the first rep's), or null. */
export function repTimes(set) {
  const r = set?.repAt;
  if (!Array.isArray(r) || r.length < 2 || !r.every(isNum)) return null;
  return r.every((t, i) => i === 0 || t >= r[i - 1]) ? r : null;
}

/** The rep times of a finished set (the counter's 'set' event), as saved: s from the first rep's far point. */
export function repTimesOf(ev) {
  const t = (ev?.reps ?? []).map((r) => r.t);
  if (t.length < 2 || !t.every(isNum)) return null;
  return t.map((x) => +(x - t[0]).toFixed(2));
}

/**
 * The set to race: of the sets with rep times kept and an uncorrected count, the one with the most reps (ties: the
 * quicker one). { count, repAt, time } or null.
 */
export function ghostSet(sets) {
  let best = null;
  for (const s of sets ?? []) {
    const r = repTimes(s);
    if (!r || s.count !== r.length || (isNum(s.counted) && s.counted !== s.count)) continue;
    if (!best || r.length > best.count || (r.length === best.count && r[r.length - 1] < best.repAt[best.repAt.length - 1])) {
      best = { count: r.length, repAt: r, time: s.time };
    }
  }
  return best;
}

/** The ghost's count tau seconds after this set's first rep reached its far point (0 before). */
export function ghostCount(ghost, tau) {
  if (!ghost || !isNum(tau) || tau < 0) return 0;
  let n = 0;
  for (const t of ghost.repAt) if (t <= tau) n++;
  return n;
}

/**
 * The usual time of one rep (s) of an exercise: the median over its last sets (up to 6) of each set's median time
 * between reps, from the kept rep times, else from the set's measured phases (down + hold + up + pause). NaN without.
 */
export function usualRepTime(sets) {
  const vals = [];
  for (const s of (sets ?? []).slice(-6)) {
    const r = repTimes(s);
    if (r) { vals.push(median(r.slice(1).map((t, i) => t - r[i]))); continue; }
    const p = s?.tempo;
    if (p && isNum(p.out) && isNum(p.back)) vals.push(p.out + p.back + (isNum(p.hold) ? p.hold : 0) + (isNum(p.pause) ? p.pause : 0));
  }
  const v = median(vals);
  return v > 0.2 ? v : NaN;
}

/** Most reps in one earlier set at this weight (kg) or heavier; 0 when there is none. */
export function recordReps(sets, kg = 0) {
  let best = 0;
  for (const s of sets ?? []) if (isNum(s.count) && toKg(s.weight) >= kg - 0.01) best = Math.max(best, s.count);
  return best;
}

/**
 * The "one more" moment of a rep, said once a set: 'record' (one short of the record: one more beats it), 'last'
 * (level with last time's count in this set), or null. record: recordReps (0: none); lastCount: last time's count in
 * the same set (0: none).
 */
export function oneMore(count, { record = 0, lastCount = 0 } = {}) {
  if (record >= 2 && count === record) return 'record';
  // level with last time, still under the record (above it, the record was beaten already)
  if (lastCount >= 2 && count === lastCount && (!record || count < record)) return 'last';
  return null;
}

/** The words of a "one more" moment: { say, sub }. */
export function oneMoreWords(kind, { record, lastCount }) {
  if (kind === 'record') return { say: 'One more for a record', sub: `One more beats your record of ${record}.` };
  if (kind === 'last') return { say: 'Level with last time. One more', sub: `Level with last time (${lastCount}). One more?` };
  return null;
}
