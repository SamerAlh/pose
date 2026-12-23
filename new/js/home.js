// js/home.js
// The home screen, shown while nothing runs: who is training, this week's training days, and what to do today, taken
// from the last workout (each of its exercises with a target for today and the reason: coach.js nextTarget).
// Everything comes from the training log on this device (trainingLog.js).

import * as log from './trainingLog.js';
import { byExercise, summarize, nextTarget, targetText, kgText } from './coach.js';

const DAY = 864e5;
let el = null;

function node(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** "today", "yesterday", "on Sunday" (within a week), "on 24 Nov". */
export function dayWords(t, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `on ${new Date(t).toLocaleDateString(undefined, { weekday: 'long' })}`;
  return `on ${new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

/** "No workouts this week yet.", "1 workout this week.", "3 workouts this week." */
export const weekWords = (n) => (n === 0 ? 'No workouts this week yet.' : `${n} ${n === 1 ? 'workout' : 'workouts'} this week.`);

function hello(name, now = new Date()) {
  const h = now.getHours(), part = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return name && name !== 'Me' ? `${part}, ${name}` : part;
}

export async function initHome() {
  const byId = (id) => document.getElementById(id);
  el = {
    home: byId('home'), hello: byId('homeHello'), sub: byId('homeSub'), week: byId('homeWeek'), planTitle: byId('homePlanTitle'),
    plan: byId('homePlan'), hint: byId('homeHint'), profile: byId('homeProfile'), initial: byId('whoInitial'),
  };
  if (!el.home) { el = null; return; }
  el.profile?.addEventListener('change', async () => {
    let id = el.profile.value;
    if (id === '+') {
      const name = window.prompt('Name of the person training');
      id = name?.trim() ? (await log.addProfile(name)).id : (await log.currentProfile()).id;
    }
    log.chooseProfile(id);
    window.dispatchEvent(new Event('traininglogchange'));
  });
  window.addEventListener('traininglogchange', renderHome);
  await renderHome();
}

/** The log's view of today (call when the home screen comes back: after Stop, after the workout screen closes). */
export async function renderHome() {
  if (!el) return;
  const profile = await log.currentProfile(), people = await log.profiles(), now = Date.now();
  if (el.profile) {
    el.profile.replaceChildren(...people.map((p) => new Option(p.name, p.id, false, p.id === profile.id)), new Option('Add someone…', '+'));
  }
  if (el.initial) el.initial.textContent = (profile.name.trim()[0] ?? '?').toUpperCase();
  el.hello.textContent = hello(profile.name);

  const sets = await log.setsOfProfile(profile.id);
  // this week (Monday first): the days with at least one set
  const monday = startOfDay(now) - ((new Date(now).getDay() + 6) % 7) * DAY;
  // the day's number by calendar date (Monday = 0), so a clock change does not shift a day
  const dayNo = (t) => Math.round((startOfDay(t) - monday) / DAY);
  const trained = new Set(sets.filter((s) => s.time >= monday).map((s) => dayNo(s.time)));
  const today = dayNo(now);
  el.week.replaceChildren(...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => {
    const cell = node('div', null, `week-day${trained.has(i) ? ' done' : ''}${i === today ? ' today' : ''}`);
    const dot = node('span', null, 'week-dot');
    if (trained.has(i)) dot.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg>';
    cell.setAttribute('aria-label', `${d}${trained.has(i) ? ', trained' : ''}`);
    cell.append(node('span', d, 'week-name'), dot);
    return cell;
  }));
  el.week.setAttribute('role', 'img');
  el.week.setAttribute('aria-label', `This week: ${trained.size} ${trained.size === 1 ? 'day' : 'days'} trained`);

  if (!sets.length) {
    el.sub.textContent = 'No workout on this device yet.';
    el.planTitle.hidden = true;
    el.plan.replaceChildren();
    el.hint.textContent = 'Put the phone where the camera sees your whole body, press Start and move. The app counts every full rep, '
      + 'tells exercises apart, and remembers them once you have named them.';
    return;
  }
  // the last workout: its exercises, each with today's target
  const lastTime = sets[sets.length - 1].time, lastSession = sets[sets.length - 1].sessionId;
  const workouts = new Set(sets.filter((s) => s.time >= monday).map((s) => s.sessionId)).size;
  el.sub.textContent = `Last workout ${dayWords(lastTime, now)}. ${weekWords(workouts)}`;
  const exercises = new Map((await log.exercisesOf(profile.id)).map((e) => [e.id, e]));
  const cards = [];
  for (const g of byExercise(sets.filter((s) => s.sessionId === lastSession))) {
    const e = g.exerciseId ? exercises.get(g.exerciseId) : null;
    if (!e) continue;   // unnamed movements cannot be followed
    const last = summarize(g.sets), target = nextTarget(last, profile.unit, g.sets.some((s) => s.effort === 'hard'));
    const card = node('div', null, 'plan-card'), head = node('div', null, 'plan-head');
    head.append(node('span', e.name, 'plan-name'), node('span', targetText(target, profile.unit), 'plan-target'));
    const was = `${last.counts.join(', ')}${last.topKg > 0 ? ` at ${kgText(last.topKg, profile.unit)}` : ''}`;
    card.append(head, node('div', `Last time ${was} · ${target.why}`, 'plan-why'));
    cards.push(card);
  }
  el.planTitle.hidden = !cards.length;
  el.plan.replaceChildren(...cards);
  el.hint.textContent = cards.length
    ? 'Just start moving: the app knows these exercises and counts towards the target.'
    : 'Name an exercise on the card after a set, and the app follows it from then on.';
}
