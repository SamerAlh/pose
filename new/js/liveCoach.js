// js/liveCoach.js
// What the coach knows and says during a set. For an exercise the log knows (trainingLog.js): what was done last
// time, the target for today (coach.js nextTarget), and the words for each moment: "3 to go", "target reached",
// "one more than last time", the set's result against last time's same set, what is left. Every sentence comes from
// the person's own numbers; nothing is invented, and an exercise without a name gets no targets, only the count.
// Words are picked in turn from a few variants, so the same sentence does not come twice in a row.
// repLine and setLine are pure (no DOM, no storage): bench/coach-bench.js checks them.

import * as log from './trainingLog.js';
import { summarize, workoutsOf, nextTarget, targetText, kgText } from './coach.js';
import { ghostSet, usualRepTime } from './motivation.js';

/**
 * What the log says about an exercise, for the set under way: { id, name, unit, last (summary of the last workout
 * with it, or null), target ({ sets, reps, kg, why } or null), today (reps of the sets already done in this workout),
 * bestReps (most reps in one set before today), history (every earlier set, today's too, oldest first), ghost (the
 * best set to race, motivation.js ghostSet, or null), usual (the usual time per rep, s, or NaN) }.
 */
export async function exerciseContext(exerciseId, profile) {
  const e = await log.getExercise(exerciseId);
  if (!e) return null;
  const sets = await log.setsOfExercise(exerciseId), open = await log.openSession(profile.id);
  const today = sets.filter((s) => s.sessionId === open?.id), before = sets.filter((s) => s.sessionId !== open?.id);
  const lastSets = workoutsOf(before).pop() ?? null, last = lastSets ? summarize(lastSets) : null;
  return {
    id: e.id, name: e.name, unit: profile.unit, last,
    target: last ? nextTarget(last, profile.unit, lastSets.some((s) => s.effort === 'hard')) : null,
    today: today.map((s) => s.count), bestReps: Math.max(0, ...before.map((s) => s.count)),
    history: sets, ghost: ghostSet(sets), usual: usualRepTime(sets),
  };
}

let turn = 0;
const pick = (list) => list[turn++ % list.length];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Last time: 10, 9, 8 at 20 kg" */
export function lastText(ctx) {
  if (!ctx?.last) return ctx ? 'First time logged: this sets your starting point.' : '';
  return `Last time: ${ctx.last.counts.join(', ')}${ctx.last.topKg > 0 ? ` at ${kgText(ctx.last.topKg, ctx.unit)}` : ''}`;
}

/**
 * After a counted rep: { main, sub, say } (say: words to add to the spoken count, or null). ctx: exerciseContext or
 * null (an exercise without a name); count: reps of the set so far; setNo: the set's number in this workout.
 */
export function repLine(ctx, { count, setNo }) {
  if (!ctx) return { main: '', sub: 'Name this exercise on the card after the set: it is then followed every time.', say: null };
  const target = ctx.target?.reps, same = ctx.last?.counts[setNo - 1];
  if (!target) return { main: plural(count, 'rep'), sub: lastText(ctx), say: null };
  const left = target - count;
  if (left > 3) return { main: `${count} of ${target}`, sub: lastText(ctx), say: null };
  if (left > 0) {
    return {
      main: `${left} to go`, sub: same ? `You did ${same} in this set last time.` : lastText(ctx),
      say: left === 3 && target >= 6 ? pick(['3 to go', '3 more', '3 left']) : left === 1 ? pick(['Last one', 'One more', 'Last rep']) : null,
    };
  }
  if (left === 0) {
    return { main: 'Target reached', sub: 'Stop here, or go on if it still feels easy.', say: pick(['Target reached', 'That is the target', `That is ${target}`]) };
  }
  const best = ctx.bestReps > 0 && count === ctx.bestReps + 1;
  return {
    main: `${-left} over the target`, sub: best ? `More reps than in any set before (${ctx.bestReps}).` : 'Every extra rep in full counts.',
    say: best ? pick(['New best', 'That is a new best']) : null,
  };
}

/**
 * After a set: { main, sub, say }. count: its reps; full: how many of them were full (said only when some were not);
 * setNo: its number in this workout. The result against the same set last time, then what is left of the target.
 */
export function setLine(ctx, { count, full, setNo }) {
  const said = [`Set ${setNo} done. ${plural(count, 'rep')}${full < count ? `, ${full} full` : ''}.`];
  if (!ctx) return { main: `Set ${setNo} done`, sub: 'Name it on the card to follow it next time.', say: said[0] };
  let sub = lastText(ctx);
  const same = ctx.last?.counts[setNo - 1];
  if (same) {
    const d = count - same;
    sub = d > 0 ? `${d} more than in this set last time (${same}).` : d < 0 ? `${-d} fewer than in this set last time (${same}).` : `The same as last time (${same}).`;
    said.push(d > 0 ? pick([`${d} more than last time.`, `Up ${d} on last time.`]) : d < 0 ? `${-d} fewer than last time.` : pick(['Same as last time.', 'Level with last time.']));
  } else if (ctx.last && ctx.target && count >= ctx.target.reps) {
    said.push('One more set than last time.');
  }
  const left = ctx.target ? ctx.target.sets - setNo : NaN;
  let next = '';
  if (left > 0) {
    next = `Next: set ${setNo + 1} of ${ctx.target.sets}, aim for ${ctx.target.reps}.`;
    said.push(left === 1 ? pick(['One set to go.', 'One more set.']) : `${left} sets to go.`);
  } else if (left === 0) {
    next = 'That was the last set of the target.';
    said.push(pick(['That was the last set. Well done.', 'All sets done. Good work.', 'Target done for this exercise.']));
  }
  return { main: `Set ${setNo} done`, sub: [sub, next].filter(Boolean).join(' '), say: said.join(' ') };
}

/** "Today 3 × 10 · 45 kg (every set done: 2.5 kg more)" for the start of an exercise. */
export function startLine(ctx) {
  if (!ctx) return '';
  return ctx.target ? `Today ${targetText(ctx.target, ctx.unit)} · ${ctx.target.why}` : lastText(ctx);
}
