// js/workoutUI.js
// The set card: when a set ends (during the rest), a card over the bottom of the video shows who is training, the
// exercise (recognised from the saved ones, or named once), the reps (− / + to correct the count), the weight (− / +
// one step from last time's, another value, or none, in kg or lb), and the set's tempo and depth. The weight is asked
// once per exercise and workout, after its first set: last time's, confirmed with one tap or changed; its later sets
// take it as it is (still changeable on the card). The set is saved
// right away with what the card shows, and every change updates it, so nothing is lost when it is not touched.
// Camera sessions only: a video may show someone else. The log itself is trainingLog.js (on this device only).

import { store } from './store.js';
import * as log from './trainingLog.js';
import { openWorkout } from './workoutView.js';
import { phaseWords } from './tempo.js';
import { suggestExercise, EXERCISES_3D } from './exerciseLibrary.js';
import { exerciseContext } from './liveCoach.js';
import { kgText } from './coach.js';
import { repTimesOf } from './motivation.js';

const RECOGNISED = 0.95, LIKELY = 0.85;   // likeness to take a saved exercise as it is, or to ask "Squat?"
const JOINT_NAME = { A: 'shoulder', E: 'elbow', H: 'hip', K: 'knee', T: 'trunk' };
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// the angles the rep counter counts on now: '3d' (BlazePose Lite) or '2d'
const counterPath = () => (store.counter3D ? '3d' : '2d');
function newRunId() { return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; }
let el = null, profile = null;
// this counting run's exercises (the counter's numbers) → { exerciseId, name, label, ask, weight, setIds, fp, dir }
let run = new Map(), runId = newRunId();
let shown = null;   // the set on the card: { set (as saved), n }
let saving = Promise.resolve();

const median = (a) => {
  const s = a.filter(isNum).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};

export async function initWorkoutUI() {
  const byId = (id) => document.getElementById(id);
  el = {
    card: byId('setCard'), title: byId('setCardTitle'), close: byId('setCardClose'), profile: byId('setCardProfile'),
    exercise: byId('setCardExercise'), yes: byId('setCardYes'), no: byId('setCardNo'), change: byId('setCardChange'),
    nameRow: byId('setCardNameRow'), name: byId('setCardName'), nameSave: byId('setCardNameSave'), names: byId('exerciseNames'),
    minus: byId('setCardMinus'), reps: byId('setCardReps'), plus: byId('setCardPlus'),
    wMinus: byId('setCardWMinus'), weight: byId('setCardWeight'), wPlus: byId('setCardWPlus'), unit: byId('setCardUnit'),
    none: byId('setCardNone'), last: byId('setCardLast'), info: byId('setCardInfo'), note: byId('setCardNote'),
    ask: byId('setCardAsk'), askValue: byId('setCardAskValue'), askYes: byId('setCardAskYes'), askChange: byId('setCardAskChange'),
    weightRow: byId('setCardWeightRow'),
  };
  if (!el.card) { el = null; return; }
  el.close.addEventListener('click', hideSetCard);
  document.getElementById('setCardSummary')?.addEventListener('click', () => openWorkout('now'));
  el.minus.addEventListener('click', () => edit((s) => { s.count = Math.max(0, s.count - 1); }));
  el.plus.addEventListener('click', () => edit((s) => { s.count += 1; }));
  el.wMinus.addEventListener('click', () => edit((s) => { s.weight = log.stepWeight(s.weight, -1, profile.unit); }));
  el.wPlus.addEventListener('click', () => edit((s) => { s.weight = log.stepWeight(s.weight, 1, profile.unit); }));
  el.none.addEventListener('click', () => edit((s) => { s.weight = null; }));
  el.weight.addEventListener('change', () => edit((s) => {
    const v = parseFloat(el.weight.value);
    s.weight = v > 0 ? { value: Math.min(v, 1000), unit: profile.unit } : null;
  }));
  el.unit.addEventListener('click', switchUnit);
  // the weight asked once: Yes keeps it, change opens the weight row (and any change there answers too)
  el.askYes?.addEventListener('click', () => answerWeight());
  el.askChange?.addEventListener('click', () => { answerWeight(); el.weight.focus(); el.weight.select?.(); });
  el.yes.addEventListener('click', () => confirmExercise());
  // how the set felt: one tap, or none (the next target stays the same after a hard set)
  el.feel = { easy: byId('setCardEasy'), ok: byId('setCardOk'), hard: byId('setCardHard') };
  for (const [v, b] of Object.entries(el.feel)) b?.addEventListener('click', () => edit((s) => { s.effort = s.effort === v ? null : v; }));
  el.no.addEventListener('click', () => openNaming(''));
  el.change.addEventListener('click', () => openNaming(run.get(shown?.n)?.name ?? ''));
  el.nameSave.addEventListener('click', () => nameExercise(el.name.value));
  el.name.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameExercise(el.name.value); });
  el.profile.addEventListener('change', changeProfile);
  // a backup was loaded (workoutView.js): new people, and maybe someone else training
  window.addEventListener('traininglogchange', async () => {
    const before = profile?.id;
    profile = await log.currentProfile();
    if (before && before !== profile.id) run = new Map();   // someone else: the exercises are theirs from now on
    await fillProfiles();
    paint();
  });
  profile = await log.currentProfile();
  kept = await log.persistent();
  await fillProfiles();
}

// Ask once that the log is not cleared when the device runs short of space (granted silently or not at all).
let kept = true, askedPersist = false;
function keepLog() {
  if (askedPersist) return;
  askedPersist = true;
  navigator.storage?.persist?.().catch(() => {});
}

async function fillProfiles() {
  const list = await log.profiles();
  el.profile.replaceChildren(...list.map((p) => new Option(p.name, p.id, false, p.id === profile.id)), new Option('Add someone…', '+'));
}

async function fillNames() {
  const saved = (await log.exercisesOf(profile.id)).map((e) => e.name);
  const names = [...new Set([...saved, ...log.COMMON_NAMES])];
  el.names.replaceChildren(...names.map((n) => { const o = document.createElement('option'); o.value = n; return o; }));
}

/** A new counting run (camera started, recording started, ↺): the counter numbers its exercises afresh. */
export function resetWorkoutRun() {
  run = new Map();
  runId = newRunId();
  hideSetCard();   // its set is saved; the card belongs to the run that ended
}

/** A rep was counted: the first rep of a new set closes the card (it is saved already). */
export function noteWorkoutRep(ev) {
  if (shown && (ev.exercise !== shown.n || ev.set !== shown.set.setNo || ev.n === 1)) hideSetCard();
}

export function hideSetCard() {
  if (el) el.card.hidden = true;
  shown = null;
}

// the set's phases (medians over its timed reps) and its depth (the joint that moves most, start to far position)
function setStats(ev, dir) {
  const timed = ev.reps.map((r) => r.timing).filter(Boolean);
  const tempo = timed.length ? {
    dir, out: median(timed.map((t) => t.out)), hold: median(timed.map((t) => t.hold)), back: median(timed.map((t) => t.back)),
    pause: median(timed.map((t) => t.pauseBefore)), reps: timed.length,
  } : null;
  let joint = null;
  for (const [j, v] of Object.entries(ev.fp?.D ?? {})) if (isNum(v) && (!joint || Math.abs(v) > Math.abs(ev.fp.D[joint]))) joint = j;
  return { tempo, depth: joint ? { joint, deg: Math.round(Math.abs(ev.fp.D[joint])) } : null };
}

// the last weight used for an exercise: earlier in this run, else its last saved set with a weight
async function lastWeight(entry) {
  if (entry.weight !== undefined) return entry.weight;
  if (!entry.exerciseId) return null;
  const sets = await log.setsOfExercise(entry.exerciseId);
  for (let i = sets.length - 1; i >= 0; i--) if (sets[i].weight) return sets[i].weight;
  return null;
}

/**
 * A set has ended: save it and show the card. ev: the counter's 'set' event; dir: which way the exercise goes
 * ('down', 'up', 'side' or null).
 */
export async function noteSetDone(ev, dir) {
  if (!el || !store.isCamera) return;
  const path = counterPath();   // the angles the set was counted on, as it ends
  saving = saving.then(() => saveFinishedSet(ev, dir, path)).catch((err) => console.error('training log', err));
  await saving;
}

// Which exercise a movement is. One of the person's saved ones: taken as it is when very alike, asked about when
// quite alike. Else a common exercise it looks like (exerciseLibrary.js): always asked about ("Squat?"), and saved
// as the person's own on Yes. Else unnamed. Only fingerprints on the same angles (path '2d' or '3d') are compared.
async function match(fp, dir, path) {
  const best = log.recognise(await log.exercisesOf(profile.id), fp, dir, path)[0];
  if (best?.score >= LIKELY) return { exerciseId: best.exercise.id, name: best.exercise.name, ask: best.score < RECOGNISED };
  // the counter's fingerprint is of true 3D angles with BlazePose Lite: the 3D list
  const common = suggestExercise(fp, dir, path === '3d' ? EXERCISES_3D : undefined);
  return common ? { exerciseId: null, name: common.name, ask: true } : null;
}

/**
 * Which exercise the counter's exercise number n is, as soon as it has a fingerprint (its first reps): the entry of
 * this counting run { exerciseId, name, ask, label, … }; exerciseId is null for a movement not saved yet. The set
 * card and the live coach (repCounterUI.js) share it. path: the angles the counter counts on ('2d' or '3d'); a
 * counting run has one (a change of path starts a new run).
 */
export async function identifyExercise(n, fp, dir = null, label = '', path = counterPath()) {
  if (run.has(n)) return run.get(n);
  profile = await log.currentProfile();
  const found = await match(fp, dir, path);
  if (!run.has(n)) run.set(n, { exerciseId: null, name: null, label, ask: false, setIds: [], fp, dir, path, ...found });
  return run.get(n);
}

async function saveFinishedSet(ev, dir, path) {
  profile = await log.currentProfile();
  const session = await log.sessionFor(profile.id);
  const entry = await identifyExercise(ev.exercise, ev.fp, dir, ev.label, path);
  // the whole set says more than its first reps: look again while the exercise is not sure
  if (!entry.exerciseId || entry.ask) {
    const found = await match(ev.fp, dir, entry.path);
    if (found && (!entry.exerciseId || !found.ask)) Object.assign(entry, found);
  }
  Object.assign(entry, { fp: ev.fp, dir: dir ?? entry.dir, label: ev.label });
  if (entry.exerciseId && !entry.ask && !entry.learned) { entry.learned = true; await learn(entry); }
  const { tempo, depth } = setStats(ev, dir), lastW = await lastWeight(entry);
  const set = {
    profileId: profile.id, sessionId: session.id, exerciseId: entry.ask ? null : entry.exerciseId, exerciseNo: ev.exercise,
    run: runId, label: ev.label, setNo: ev.set, time: Date.now(), count: ev.count, counted: ev.count,
    weight: lastW, tempo, depth, missed: ev.missed, full: ev.full, unclear: ev.unclear, cues: ev.cues, fp: ev.fp,
    // each rep's time (s from the first rep's far point): the set a later one races (motivation.js ghost)
    ...(repTimesOf(ev) ? { repAt: repTimesOf(ev) } : {}),
    ...(entry.path === '3d' ? { counter: '3d' } : {}),   // counted (fp, depth) on 3D angles; none: 2D, as before
  };
  await log.saveSet(set);
  keepLog();
  entry.setIds.push(set.id);
  entry.weight = set.weight;
  session.end = set.time;
  await log.saveSession(session);
  // the weight asked after the exercise's first set of this workout (this run's first, and none earlier today)
  const ask = !entry.weightAsked && !(await earlierToday(entry, session.id, set.id));
  entry.weightAsked = true;
  shown = { set, n: ev.exercise, lastW, target: null, ask };
  paint();
  el.card.hidden = false;
  await noteTarget(entry);
}

// a set of the same saved exercise earlier in this workout (the app reloaded in between: asked already)
async function earlierToday(entry, sessionId, except) {
  if (entry.setIds.length > 1) return true;
  if (!entry.exerciseId) return false;
  return (await log.setsOfSession(sessionId)).some((x) => x.exerciseId === entry.exerciseId && x.id !== except);
}

// the weight question answered (Yes, change, or a change on the weight row): the row stays for corrections
function answerWeight(repaint = true) {
  if (!shown) return;
  shown.ask = false;
  if (repaint) paint();
}

// today's target for the card's exercise (from its last workout), shown next to last time's weight
async function noteTarget(entry) {
  if (!shown || !entry?.exerciseId) return;
  const at = shown;
  const ctx = await exerciseContext(entry.exerciseId, profile).catch(() => null);
  if (shown !== at) return;
  shown.target = ctx?.target ?? null;
  paint();
}

// the exercise learns how it looked this time (one more fingerprint), and is marked as used
async function learn(entry) {
  const e = await log.getExercise(entry.exerciseId);
  if (!e) return;
  log.addPrint(e, entry.fp, entry.dir, entry.path);
  await log.saveExercise(e);
}

// apply a change to the set on the card, save it, repaint
async function edit(change) {
  if (!shown) return;
  change(shown.set);
  if (shown.ask) answerWeight(false);
  const entry = run.get(shown.n);
  if (entry) entry.weight = shown.set.weight;
  saving = saving.then(() => log.saveSet(shown.set));
  await saving;
  paint();
}

// the run's sets of the card's exercise get its saved exercise
async function assign(entry) {
  for (const id of entry.setIds) {
    const s = id === shown?.set.id ? shown.set : null;
    if (s) { s.exerciseId = entry.exerciseId; await log.saveSet(s); continue; }
    // earlier sets of this exercise in the run: update them from the log
    const sets = await log.setsOfSession(shown.set.sessionId);
    const old = sets.find((x) => x.id === id);
    if (old) { old.exerciseId = entry.exerciseId; await log.saveSet(old); }
  }
}

async function confirmExercise() {
  const entry = run.get(shown?.n);
  // a common exercise suggested by the app: it becomes one of the person's own (or joins theirs of that name)
  if (entry?.ask && !entry.exerciseId && entry.name) { await nameExercise(entry.name); return; }
  if (!entry?.exerciseId) return;
  entry.ask = false;
  entry.learned = true;
  await learn(entry);
  await assign(entry);
  paint();
  named(shown.n);
}

// the exercise of the counter's number n has a name now: the live coach follows it from here
function named(n) {
  window.dispatchEvent(new CustomEvent('exercisenamed', { detail: { n } }));
}

async function openNaming(value) {
  await fillNames();
  el.name.value = value;
  el.nameRow.hidden = false;
  el.name.focus();
}

// a name typed or picked: an exercise of that name, or a new one with this movement
async function nameExercise(raw) {
  const name = raw.trim(), entry = run.get(shown?.n);
  if (!name || !entry) return;
  const same = (await log.exercisesOf(profile.id)).find((e) => e.name.toLowerCase() === name.toLowerCase());
  const e = same ?? await log.addExercise(profile.id, name, entry.fp, entry.dir, entry.path);
  Object.assign(entry, { exerciseId: e.id, name: e.name, ask: false });
  entry.learned = true;
  if (same) await learn(entry);
  await assign(entry);
  el.nameRow.hidden = true;
  paint();
  named(shown.n);
  await noteTarget(entry);
}

async function switchUnit() {
  const unit = profile.unit === 'kg' ? 'lb' : 'kg';
  profile.unit = unit;
  await log.saveProfile(profile);
  await edit((s) => {
    if (!s.weight) return;
    // the same weight in the other unit, to the nearest step
    const v = unit === 'lb' ? log.toKg(s.weight) / log.KG_PER_LB : log.toKg(s.weight);
    s.weight = { value: Math.round(v / log.STEP[unit]) * log.STEP[unit], unit };
  });
}

// someone else is training: the card's set moves to them, and the exercises are theirs from now on
async function changeProfile() {
  let id = el.profile.value;
  if (id === '+') {
    const name = window.prompt('Name of the person training');
    if (!name?.trim()) { await fillProfiles(); return; }
    id = (await log.addProfile(name)).id;
  }
  log.chooseProfile(id);
  profile = await log.currentProfile();
  run = new Map();
  await fillProfiles();
  if (shown) {
    const session = await log.sessionFor(profile.id);
    Object.assign(shown.set, { profileId: profile.id, sessionId: session.id, exerciseId: null });
    run.set(shown.n, { exerciseId: null, name: null, label: shown.set.label, ask: false, setIds: [shown.set.id], fp: shown.set.fp, dir: shown.set.tempo?.dir ?? null, weight: shown.set.weight });
    await log.saveSet(shown.set);
  }
  paint();
  window.dispatchEvent(new Event('traininglogchange'));
}

function paint() {
  if (!el || !shown) return;
  const s = shown.set, entry = run.get(shown.n) ?? {};
  el.title.textContent = `Set ${s.setNo} done`;
  el.profile.value = profile.id;
  const named = entry.name && !entry.ask;
  el.exercise.textContent = entry.ask ? `${entry.name}?` : named ? entry.name : `Exercise ${shown.n} · ${s.label}`;
  el.yes.hidden = el.no.hidden = !entry.ask;
  el.change.hidden = !!entry.ask;
  el.change.textContent = named ? 'change' : 'name it';
  el.reps.textContent = `${s.count} ${s.count === 1 ? 'rep' : 'reps'}${s.count !== s.counted ? ` (counted ${s.counted})` : ''}${s.full < s.counted ? `, ${s.full} full` : ''}`;
  const w = s.weight;
  if (document.activeElement !== el.weight) el.weight.value = w ? +((w.unit === profile.unit ? w.value : log.toKg(w) / (profile.unit === 'lb' ? log.KG_PER_LB : 1)).toFixed(2)) : '';
  el.weight.placeholder = 'none';
  el.unit.textContent = profile.unit;
  if (el.ask) {
    el.ask.hidden = !shown.ask;
    el.weightRow.hidden = !!shown.ask;
    el.askValue.textContent = w ? log.weightText(w, profile.unit) : 'no weight';
    el.askYes.textContent = w ? 'Yes' : 'Right';
    el.askYes.setAttribute('aria-label', `Keep ${el.askValue.textContent}`);
  }
  el.wMinus.disabled = !w;
  el.none.setAttribute('aria-pressed', String(!w));
  const hints = [];
  if (shown.lastW) hints.push(`last ${log.weightText(shown.lastW, profile.unit)}`);
  if (shown.target?.kg > 0 && Math.abs(shown.target.kg - log.toKg(shown.lastW)) > 0.01) hints.push(`today's target ${kgText(shown.target.kg, profile.unit)}`);
  el.last.textContent = hints.join(' · ');
  for (const [v, b] of Object.entries(el.feel ?? {})) b?.setAttribute('aria-pressed', String(s.effort === v));
  const parts = [];
  if (s.tempo) {
    const words = phaseWords(s.tempo.dir), f = (v) => (isNum(v) ? v.toFixed(1) : '–');
    parts.push(`${words.out} ${f(s.tempo.out)}${s.tempo.hold >= 0.2 ? ` · hold ${f(s.tempo.hold)}` : ''} · ${words.back} ${f(s.tempo.back)} s`);
  }
  if (s.depth) parts.push(`${JOINT_NAME[s.depth.joint]} ${s.depth.deg}°${log.pathOf(s) === '3d' ? ' (3D)' : ''}`);
  el.info.textContent = parts.join(' · ');
  // the cues of the reps that were not full (sets saved before every rep counted: of the movements not counted)
  const tally = (list) => { const m = new Map(); for (const c of list) m.set(c, (m.get(c) ?? 0) + 1); return [...m].map(([c, n]) => (n > 1 ? `${c} ×${n}` : c)).join(', '); };
  const notes = [];
  if (s.missed?.length) notes.push(`${s.missed.length} not counted: ${tally(s.missed)}`);
  if (s.cues?.length) notes.push(`${s.cues.length} not full: ${tally(s.cues)}`);
  if (s.unclear > 0) notes.push(`${s.unclear} not seen clearly enough to grade`);
  if (!kept) notes.push('The browser blocks storage here (private window?): this log is kept for this visit only.');
  el.note.textContent = notes.join(' · ');
}

/** The weight the counter's exercise n is done with now: this run's (as on its last card), else its last saved one
 *  (null: none, or unknown). */
export async function weightNow(n) {
  const entry = run.get(n);
  return entry ? lastWeight(entry) : null;
}

/** How many sets were saved since time t (ms), once the saves under way are done (for the summary on Stop). */
export async function setsSavedSince(t) {
  await saving;
  const p = await log.currentProfile(), session = await log.openSession(p.id);
  return session ? (await log.setsOfSession(session.id)).filter((x) => x.time >= t).length : 0;
}
