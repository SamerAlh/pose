// js/coach.js
// What a workout says, from the training log (trainingLog.js): each exercise's sets summed up, compared with the last
// workout that had the same exercise, the records it set, and at most two suggestions for next time. Plain rules that
// can be explained (no AI). Reps and weights are what was counted (and corrected) and entered; range and tempo are
// measured, so a change in them is only reported when it is larger than their measurement error (5° of range, 0.3 s of
// a phase). Range of motion is a 2D angle: it compares well only with the camera at the same place. With BlazePose
// Lite it is a 3D angle (sets marked counter: '3d'): a range is compared only with one on the same angles.
// No DOM.

import { toKg, KG_PER_LB, STEP, pathOf } from './trainingLog.js';
import { phaseWords } from './tempo.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => {
  const s = a.filter(isNum).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};
const sum = (a) => a.reduce((x, y) => x + y, 0);
export const RANGE_STEP = 5;    // °: a smaller change of range is within the measurement error
export const TEMPO_STEP = 0.3;  // s: the same for a phase's duration
const JOINT = { A: 'shoulder', E: 'elbow', H: 'hip', K: 'knee', T: 'trunk' };

/** Epley's estimate of the most weight that could be lifted once, from reps at a weight (for 1–12 reps). */
export const oneRepMax = (kg, reps) => (kg > 0 && reps >= 1 && reps <= 12 ? kg * (1 + reps / 30) : NaN);

/** A weight in kg shown in a unit ("42.5 kg", "95 lb"). */
export function kgText(kg, unit) {
  if (!(kg > 0)) return 'no weight';
  const v = unit === 'lb' ? kg / KG_PER_LB : kg;
  return `${+v.toFixed(1)} ${unit}`;
}

/** Sets grouped by exercise: named ones by their exercise, unnamed ones by counting run and number. */
export function byExercise(sets) {
  const groups = new Map();
  for (const s of sets) {
    const key = s.exerciseId ?? `run:${s.run ?? ''}:${s.exerciseNo}`;
    if (!groups.has(key)) groups.set(key, { key, exerciseId: s.exerciseId ?? null, label: s.label, sets: [] });
    groups.get(key).sets.push(s);
  }
  return [...groups.values()];
}

// the angles the sets' ranges were measured on: '2d', '3d', 'mixed', or null without a range
function rangePath(sets) {
  const paths = new Set(sets.filter((s) => isNum(s.depth?.deg)).map(pathOf));
  return paths.size > 1 ? 'mixed' : paths.size ? [...paths][0] : null;
}

/** One exercise's sets in one workout, summed up (weights in kg). */
export function summarize(sets) {
  const kgs = sets.map((s) => toKg(s.weight)), top = Math.max(0, ...kgs);
  return {
    sets: sets.length,
    reps: sum(sets.map((s) => s.count)),
    counts: sets.map((s) => s.count),
    topKg: top,
    repsAtTop: sets.filter((s, i) => kgs[i] === top).map((s) => s.count),
    volumeKg: sum(sets.map((s, i) => s.count * kgs[i])),
    best1rm: Math.max(0, ...sets.map((s, i) => oneRepMax(kgs[i], s.count)).filter(isNum)),
    // reps not in full: counted and graded not full (cues), or, in sets saved before every rep counted, movements
    // not counted (missed: those sets' attempts were count + missed)
    missed: sum(sets.map((s) => s.missed?.length ?? 0)),
    notFull: sum(sets.map((s) => s.cues?.length ?? 0)),
    cues: sets.flatMap((s) => [...(s.missed ?? []), ...(s.cues ?? [])]),
    // range on the angles the sets were counted on (rangePath '2d' or '3d'); none when the workout mixed both
    range: rangePath(sets) === 'mixed' ? NaN : median(sets.map((s) => s.depth?.deg)),
    rangePath: rangePath(sets),
    joint: sets.find((s) => s.depth)?.depth.joint ?? null,
    out: median(sets.map((s) => s.tempo?.out)),
    back: median(sets.map((s) => s.tempo?.back)),
    dir: sets.find((s) => s.tempo?.dir)?.tempo.dir ?? null,
    time: sets[0]?.time,
  };
}

/** What changed since the last time: [{ text, tone: 'up' | 'down' | 'same' }] (tone: more or less, not good or bad). */
export function changes(now, before, unit) {
  if (!before) return [];
  const out = [];
  if (now.topKg > 0 || before.topKg > 0) {
    if (Math.abs(now.topKg - before.topKg) > 0.01) {
      out.push({ text: `weight ${kgText(before.topKg, unit)} → ${kgText(now.topKg, unit)}`, tone: now.topKg > before.topKg ? 'up' : 'down' });
    } else {
      const a = sum(now.repsAtTop), b = sum(before.repsAtTop);
      out.push({ text: `reps at ${kgText(now.topKg, unit)}: ${before.repsAtTop.join(', ')} → ${now.repsAtTop.join(', ')}`, tone: a > b ? 'up' : a < b ? 'down' : 'same' });
    }
    if (before.volumeKg > 0 && now.volumeKg > 0) {
      const p = now.volumeKg / before.volumeKg - 1;
      if (Math.abs(p) >= 0.05) out.push({ text: `volume ${p > 0 ? '+' : ''}${Math.round(100 * p)}%`, tone: p > 0 ? 'up' : 'down' });
    }
  } else if (now.reps !== before.reps || now.sets !== before.sets) {
    out.push({ text: `sets × reps ${before.counts.join(', ')} → ${now.counts.join(', ')}`, tone: now.reps > before.reps ? 'up' : now.reps < before.reps ? 'down' : 'same' });
  }
  // degrees compare only on the same angles: a 3D range never against a 2D one
  if (isNum(now.range) && isNum(before.range) && now.joint === before.joint && now.rangePath === before.rangePath
      && Math.abs(now.range - before.range) >= RANGE_STEP) {
    out.push({ text: `range (${JOINT[now.joint]}) ${Math.round(before.range)}° → ${Math.round(now.range)}°`, tone: now.range > before.range ? 'up' : 'down' });
  }
  const words = phaseWords(now.dir ?? before.dir);
  for (const [k, w] of [['out', words.out], ['back', words.back]]) {
    if (isNum(now[k]) && isNum(before[k]) && Math.abs(now[k] - before[k]) >= TEMPO_STEP) {
      out.push({ text: `${w} ${before[k].toFixed(1)} → ${now[k].toFixed(1)} s`, tone: now[k] > before[k] ? 'up' : 'down' });
    }
  }
  return out;
}

/**
 * Records set in a workout against all earlier ones: heaviest weight, most reps in one set (at that weight or more,
 * or without weight), best estimated one-rep max. history: summaries of the earlier workouts with this exercise.
 */
export function records(now, history, unit) {
  if (!history.length) return [];
  const out = [];
  const heaviest = Math.max(0, ...history.map((h) => h.topKg));
  if (now.topKg > heaviest + 0.01) out.push(`heaviest so far: ${kgText(now.topKg, unit)}`);
  // most reps at this weight, only when it was lifted before (at a new heaviest weight any reps are a first)
  const before = history.filter((h) => h.topKg >= now.topKg - 0.01);
  const bestAt = Math.max(0, ...before.flatMap((h) => h.repsAtTop)), nowBest = Math.max(0, ...now.repsAtTop);
  if (before.length && nowBest > bestAt) out.push(now.topKg > 0 ? `most reps at ${kgText(now.topKg, unit)}: ${nowBest}` : `most reps in a set: ${nowBest}`);
  const best = Math.max(0, ...history.map((h) => h.best1rm));
  if (now.best1rm > 1.01 * best && best > 0 && !(now.topKg > heaviest + 0.01)) out.push(`best estimated max: ${kgText(now.best1rm, unit)}`);
  return out;
}

/** At most two suggestions for next time, each with its reason. before: the last workout's summary (or null). */
// reps not in full and all reps tried, in sets of both kinds (see summarize)
const notInFull = (s) => s.missed + (s.notFull ?? 0);
const attemptsOf = (s) => s.reps + s.missed;

export function suggestions(now, before, unit) {
  const out = [];
  const bad = notInFull(now), attempts = attemptsOf(now);
  if (bad >= 2 && bad / attempts >= 0.2) {
    const tally = new Map();
    for (const c of now.cues) tally.set(c, (tally.get(c) ?? 0) + 1);
    const top = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
    out.push(`${bad} of ${attempts} reps were not full${top ? ` (mostly "${top}")` : ''}: keep this ${now.topKg > 0 ? 'weight' : 'level'} until every rep is full.`);
  }
  if (now.sets >= 2 && now.counts[0] >= 4 && now.counts[now.counts.length - 1] <= 0.7 * now.counts[0]) {
    out.push(`Reps fell from ${now.counts[0]} to ${now.counts[now.counts.length - 1]} over the sets: rest longer between sets, or stay here next time.`);
  }
  if (out.length) return out.slice(0, 2);
  const clean = bad === 0;
  if (!before) {
    out.push(`First time logged: next time aim for the same ${now.topKg > 0 ? 'weight' : 'sets'} with one more rep.`);
  } else if (clean && now.topKg > 0 && Math.abs(now.topKg - before.topKg) <= 0.01 && sum(now.repsAtTop) >= sum(before.repsAtTop)
    && Math.min(...now.repsAtTop) >= Math.min(...before.repsAtTop)) {
    out.push(`Every set at ${kgText(now.topKg, unit)} in full, as many reps as last time or more: try ${kgText(now.topKg + (unit === 'lb' ? STEP.lb * KG_PER_LB : STEP.kg), unit)} next time.`);
  } else if (clean && now.topKg === 0 && before.topKg === 0 && now.reps >= before.reps) {
    out.push('All reps in full, as many as last time or more: try one more rep per set next time.');
  } else if (clean && now.topKg > before.topKg + 0.01) {
    out.push(`Heavier than last time with every rep in full: stay at ${kgText(now.topKg, unit)} until the reps are back to last time's.`);
  }
  return out.slice(0, 2);
}

/** An exercise's sets grouped into its workouts (by session), oldest first: [[set, …], …]. */
export function workoutsOf(sets) {
  const by = new Map();
  for (const s of [...sets].sort((a, b) => a.time - b.time)) {
    if (!by.has(s.sessionId)) by.set(s.sessionId, []);
    by.get(s.sessionId).push(s);
  }
  return [...by.values()];
}

/**
 * The target for an exercise's next workout, from its last one (a summary; `hard`: a set of it was marked hard):
 * { sets, reps, kg, why }. Small steps, one thing at a time: first every rep in full, then every set at the best
 * set's reps, then one step more weight (or one rep more without weight). A plain rule that can be explained.
 */
export function nextTarget(last, unit, hard = false) {
  if (!last || !last.sets) return null;
  const goal = Math.max(...last.repsAtTop), kg = last.topKg, bad = notInFull(last), attempts = attemptsOf(last);
  const step = unit === 'lb' ? STEP.lb * KG_PER_LB : STEP.kg;
  const base = { sets: last.sets, reps: goal, kg };
  if (bad >= 2 && bad / attempts >= 0.2) return { ...base, why: 'every rep in full first' };
  if (Math.min(...last.counts) < goal || last.repsAtTop.length < last.sets) {
    return { ...base, why: last.sets > 1 ? `finish all ${last.sets} sets` : 'same again' };
  }
  if (hard) return { ...base, why: 'it felt hard: same again' };
  if (kg > 0) return { ...base, kg: kg + step, why: `every set done: ${kgText(step, unit)} more` };
  return { ...base, reps: goal + 1, why: 'every set done: one more rep' };
}

/** "3 × 10 · 45 kg" */
export function targetText(t, unit) {
  return `${t.sets} × ${t.reps}${t.kg > 0 ? ` · ${kgText(t.kg, unit)}` : ''}`;
}
