// js/repCounterUI.js
// The training panel under the video. The exercise (its name once the log knows it, else its number and the body
// parts that move) and the set are shown over the video; under it the reps of the set in a ring that fills towards
// the target, what the coach says ("3 to go", "Go lower", "Set 2 done", the rest time), and the last rep in three
// numbers: its pace against the set's average, its range against the first reps, its tempo (down and up).
// Every rep of the exercise counts; one that was not full says why ("Go lower · knee 70°, aim 95°"), one the camera
// did not see well enough to grade says so; a rep that is getting shallower than the first reps gets a tip; with a
// target tempo set, a rep that rushes a phase gets a tip.
// Details: a plot of the set, each rep's range against the first reps (the line a rep must reach is drawn) and its
// time against the average. Counts, names, tips and the set's result can be spoken (liveCoach.js has the words).
// With the camera, what about its set-up keeps the app from counting ("Step back: your feet are cut off",
// cameraCoach.js) takes the coach line while the problem lasts, and is spoken once per kind in a camera session, when
// the person is still (not during a rep).
// From the person's own history of the exercise only (motivation.js; nothing new without history): a thin second
// arc on the ring, their best set at the same moment of the set (the ghost); a slim bar under the pace, this rep's
// time against their usual time per rep; "One more" said once a set, level with last time's count or one short of
// their record; and a short celebration when the set beats the record (most reps at this weight or heavier).
// Fed by the detection loop (pose.js) and the frame-by-frame video analysis (videoAnalysis.js). With BlazePose Lite
// the counter is fed true 3D joint angles (pose.js counterAngles) and counts with its 3D options (COUNTER_3D), names
// from the 3D list (exerciseLibrary.js EXERCISES_3D, workoutUI.js); the camera coach stays on the 2D angles.

import { store } from './store.js';
import { createRepCounter, COUNTER_3D } from './repCounter.js';
import { createCameraCoach } from './cameraCoach.js';
import { createLightMeter } from './light.js';
import { noteSetDone, noteWorkoutRep, resetWorkoutRun, identifyExercise, weightNow } from './workoutUI.js';
import { ghostCount, recordReps, oneMore, oneMoreWords } from './motivation.js';
import { toKg, weightText } from './trainingLog.js';
import { angleConfidence } from './angles.js';
import * as log from './trainingLog.js';
import { exerciseContext, repLine, setLine, startLine } from './liveCoach.js';
import {
  loadTarget, saveTarget, targetText, movementDirection, usualDirection, phaseWords, asTempo, tempoFault, tempoCue,
  formatTiming, TEMPO_PARTS,
} from './tempo.js';

let counter = createRepCounter();
const JOINT = {
  AL: 'left shoulder', AR: 'right shoulder', EL: 'left elbow', ER: 'right elbow', HL: 'left hip', HR: 'right hip',
  KL: 'left knee', KR: 'right knee', TL: 'trunk', TR: 'trunk',
};
const PART = { A: 'shoulder', E: 'elbow', H: 'hip', K: 'knee', T: 'trunk' };
const NOTE_SHOWN = 4;   // s a "not full" note, a tip or a tempo note stays up
const VOICE_KEY = 'poseTracker.repVoice';
const RING = 2 * Math.PI * 52;   // the ring's circumference (r = 52 in its viewBox)
const RING_GHOST = 2 * Math.PI * 43;   // the ghost's arc, inside it
const POSE_PARTS = new Set(['nose', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist',
  'right_wrist', 'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle']);
let el = null, shownKey = '', plotKey = '', voice = false, target = loadTarget();
// recent poses (which way a movement goes), each exercise's last directions, the last rep's tempo and tempo tip
let poses = [], dirs = new Map(), tempo = null, tempoNote = null;
// what the log knows of each exercise of this run (counter number → { entry, ctx }), the coach's last words, the
// last finished set (for the rest time), the last set's plot (kept through the rest), a tip on a counted rep
let known = new Map(), words = null, rested = null, lastTrack = null, tip = null;
// the count last spoken, and the exercise whose name is being looked up while its first reps come in
let saidCount = null, naming = null;
// the camera coach: on during a camera session; what the counter knows of the exercise (its fingerprint, the time of
// its last rep), the advice shown, the kinds of advice already spoken in this camera session
const cameraCoach = createCameraCoach(), lightMeter = createLightMeter();
let coachOn = false, coachKnow = null, advice = null, spoken = new Set();
// the set under way (setRun), for the ghost and the record: { key, far (its first rep's far point, s), lags (s from a rep's far
// point to its count), kg (the weight it is done with), record, lastCount, said ("one more" said), beat (the record) }
let setRun = null, cheer = null;

export function initRepCounterUI() {
  const byId = (id) => document.getElementById(id);
  el = {
    box: byId('repCounter'), exercise: byId('repExercise'), count: byId('repCount'), label: byId('repLabel'),
    detail: byId('repDetail'), tempo: byId('repTempo'), sets: byId('repSets'), miss: byId('repMiss'),
    voice: byId('repVoiceBtn'), reset: byId('repResetBtn'), tempoBtn: byId('repTempoBtn'), panel: byId('repTempoPanel'),
    tempoText: byId('repTempoText'), arc: byId('repArc'), of: byId('repOf'), line: byId('coachLine'), sub: byId('coachSub'),
    pace: byId('statPace'), paceD: byId('statPaceD'), rangeK: byId('statRangeK'), range: byId('statRange'), rangeD: byId('statRangeD'),
    tempoK: byId('statTempoK'), tempoV: byId('statTempo'), tempoD: byId('statTempoD'),
    ghost: byId('repGhost'), paceBar: byId('statPaceBar'), paceFill: byId('statPaceFill'),
    plot: byId('repPlot'), plotTitle: byId('repPlotTitle'), plotNote: byId('repPlotNote'),
    save: byId('tempoSave'), off: byId('tempoOff'), inputs: Object.fromEntries(TEMPO_PARTS.map((k) => [k, byId(`tempo_${k}`)])),
  };
  if (!el.box) { el = null; return; }
  const canSpeak = 'speechSynthesis' in window;
  try { voice = canSpeak && localStorage.getItem(VOICE_KEY) === '1'; } catch { /* storage blocked */ }
  el.voice.hidden = !canSpeak;
  el.voice.addEventListener('click', () => {
    voice = !voice;
    try { localStorage.setItem(VOICE_KEY, voice ? '1' : '0'); } catch { /* this session only */ }
    if (voice) speak('Voice on'); else speechSynthesis.cancel();
    paintVoice();
  });
  el.reset.addEventListener('click', resetReps);
  if (el.tempoBtn && el.panel) {
    el.tempoBtn.addEventListener('click', () => {
      el.panel.hidden = !el.panel.hidden;
      if (!el.panel.hidden) for (const k of TEMPO_PARTS) el.inputs[k].value = target?.[k] > 0 ? target[k] : '';
    });
    el.save.addEventListener('click', () => {
      const t = {};
      for (const k of TEMPO_PARTS) { const v = parseFloat(el.inputs[k].value); t[k] = Number.isFinite(v) && v > 0 ? Math.min(v, 30) : 0; }
      setTarget(TEMPO_PARTS.some((k) => t[k] > 0) ? t : null);
    });
    el.off.addEventListener('click', () => setTarget(null));
  }
  // an exercise was named or confirmed on the set card, a set was saved, someone else trains: look it up again
  window.addEventListener('exercisenamed', (e) => refresh(e.detail?.n));
  window.addEventListener('traininglogchange', () => { known = new Map(); shownKey = ''; });
  paintVoice();
  paintTarget();
  renderRepCounter();
}

function setTarget(t) {
  target = t;
  saveTarget(t);
  el.panel.hidden = true;
  tempoNote = null;
  shownKey = '';
  paintTarget();
  renderRepCounter();
}

function paintVoice() {
  el.voice.querySelector('use')?.setAttribute('href', voice ? '#i-voice' : '#i-mute');
  el.voice.setAttribute('aria-pressed', String(voice));
  const text = voice ? 'Counts, names and tips are spoken: tap for silence' : 'Speak counts, names and tips out loud';
  el.voice.title = text;
  el.voice.setAttribute('aria-label', text);
}

function paintTarget() {
  if (!el?.tempoBtn) return;
  if (el.tempoText) el.tempoText.textContent = target ? targetText(target) : '';
  el.tempoBtn.setAttribute('aria-pressed', String(!!target));
  const text = target
    ? `Target tempo ${targetText(target)} (s down, bottom, up, top): tap to change`
    : 'Set a target tempo (seconds down, at the bottom, up, at the top)';
  el.tempoBtn.title = text;
  el.tempoBtn.setAttribute('aria-label', text);
}

function speak(text) {
  try {
    speechSynthesis.cancel();   // a count never waits behind an older one
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';           // the words are English, whatever the phone's language
    u.rate = 1.1;
    speechSynthesis.speak(u);
  } catch { /* no speech available */ }
}

function flash(cls) {
  if (!el) return;
  el.box.classList.remove('bump', 'missed');
  void el.box.offsetWidth;   // restart the animation
  el.box.classList.add(cls);
}

// the pose nearest to time t among the recent ones
function poseAt(t) {
  let lo = 0, hi = poses.length - 1;
  if (hi < 0) return null;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (poses[mid].t < t) lo = mid; else hi = mid; }
  const p = Math.abs(poses[lo].t - t) <= Math.abs(poses[hi].t - t) ? poses[lo] : poses[hi];
  return Math.abs(p.t - t) < 0.3 ? p.pose : null;
}

/** One analysed frame: its own time (s), the angles measured in it and the pose (null when nobody was found). */
export function noteRepFrame(t, angles, pose) {
  if (pose?.keypoints) {
    poses.push({ t, pose: { keypoints: pose.keypoints.filter((k) => POSE_PARTS.has(k.name)).map(({ name, x, y, score }) => ({ name, x, y, score })) } });
    while (poses.length && poses[0].t < t - 25) poses.shift();
  }
  const ev = counter.push(t, pose ? angles : null, pose ? angleConfidence(pose) : null);
  if (ev?.kind === 'rep') coachKnow = { fp: counter.state().fp, lastRep: t };
  if (ev) handleEvent(ev);
}

/** A camera session starts: the camera coach looks afresh, and may say each kind of advice once again. */
export function startCameraCoach() {
  coachOn = true;
  cameraCoach.reset();
  lightMeter.reset();
  coachKnow = advice = null;
  spoken = new Set();
  shownKey = '';
}

/** One frame of the live camera (not a video file) for the camera coach: the pose (null: nobody found), the frame's
 *  size, the angles measured in it, and the video (its brightness is measured about once a second). */
export function noteCameraFrame(t, pose, width, height, angles, source = null) {
  if (!coachOn) return;
  const light = source ? lightMeter.measure(source, t) : null;
  advice = cameraCoach.push(t, pose, width, height, { angles, fp: coachKnow?.fp, lastRep: coachKnow?.lastRep, light });
  // said once per kind, while the person is still, and never over the count
  if (advice && voice && !spoken.has(advice.kind) && cameraCoach.calm() && !speechSynthesis.speaking) {
    spoken.add(advice.kind);
    speak(advice.text);
  }
}

// What the log knows of the counter's exercise n: looked up once, from the fingerprint of its first reps.
async function know(n) {
  if (known.has(n)) return known.get(n);
  const s = counter.state();
  if (s.exercise !== n || !s.fp) return null;
  const slot = { entry: null, ctx: null };
  known.set(n, slot);
  try {
    slot.entry = await identifyExercise(n, s.fp, usualDirection(dirs.get(n) ?? []), s.label);
    if (slot.entry.exerciseId) slot.ctx = await exerciseContext(slot.entry.exerciseId, await log.currentProfile());
  } catch (err) { console.error('live coach', err); }
  shownKey = '';
  return slot;
}

// after a name was given or a set saved: the exercise's context again
async function refresh(n) {
  if (n == null) return;
  known.delete(n);
  const slot = await know(n);
  if (slot && rested?.exercise === n && words?.set) words = { ...setLine(slot.ctx, rested), set: true };
  shownKey = '';
  renderRepCounter();
}

const nameOf = (slot) => (slot?.entry?.name ? `${slot.entry.name}${slot.entry.ask ? '?' : ''}` : '');

async function handleEvent(ev) {
  if (ev.kind === 'tempo') { noteTempo(ev); return; }
  if (ev.kind === 'set') {
    // the set card (saved on this device; camera only), then what the coach says of the set
    rested = { exercise: ev.exercise, setNo: ev.set, count: ev.count, full: ev.full, t: ev.end };
    saidCount = null;   // the next set counts from 1 again
    const slot = known.get(ev.exercise);
    words = { ...setLine(slot?.ctx ?? null, rested), set: true };
    if (voice) speak(words.say);
    await noteSetDone(ev, usualDirection(dirs.get(ev.exercise) ?? []));
    await refresh(ev.exercise);   // today's sets now include this one; a name may have been found from the whole set
    return;
  }
  noteWorkoutRep(ev);
  flash('bump');
  rested = null;
  tip = ev.tip ? { t: ev.t, cue: ev.tip, vs: ev.vs } : null;
  const first = !known.has(ev.exercise);
  if (first) naming = ev.exercise;
  const slot = await know(ev.exercise);
  if (first && naming === ev.exercise) naming = null;
  const st = counter.state(), n = st.count;
  // a rep counted in the same frame as this one that was not full (a shallow one the next rep confirmed)
  const along = st.graded && st.graded !== ev && st.graded.countedAt === ev.countedAt ? st.graded : null;
  words = repLine(slot?.ctx ?? null, { count: n, setNo: ev.set });
  await motivate(ev, st, slot?.ctx ?? null);
  shownKey = '';
  if (!voice) return;
  // The count is said once: while the exercise's name is being looked up (its first reps come in together), by the
  // rep that looks it up; a later event that brings no new count and nothing to say about a rep stays silent.
  if (!first && (naming === ev.exercise || (n === saidCount && !(ev.cue ?? ev.tip ?? along) && !ev.newExercise && !ev.backTo))) return;
  saidCount = n;
  // the exercise by its name when it starts (or comes back), the count, then what kept the rep from being full (this
  // one's, or the one counted with it), the tip or the coach's words
  const name = slot?.entry?.name && !slot.entry.ask ? slot.entry.name : '';
  const lead = first || ev.newExercise || ev.backTo ? (name ? `${name}. ` : ev.newExercise ? 'New exercise. ' : ev.backTo ? `Exercise ${ev.exercise} again. ` : '') : '';
  const after = ev.cue ?? (along ? `Rep ${along.n}: ${along.cue}` : null) ?? ev.tip ?? words.say;
  speak(`${lead}${n}${after ? `. ${after}` : ''}`);
}

// The set's clock and the person's numbers for it (at its first rep), then "one more" and the record at each rep.
async function motivate(ev, st, ctx) {
  const key = `${ev.exercise}:${ev.set}`;
  if (setRun?.key !== key) {
    // the first rep's far point: this rep's, less the times between the set's reps so far
    const reps = st.track?.reps ?? [];
    const since = reps.filter((r) => r.n > 1 && r.n <= ev.n).reduce((a, r) => a + (Number.isFinite(r.duration) ? r.duration : 0), 0);
    setRun = { key, far: Number.isFinite(ev.tFar) ? ev.tFar - since : NaN, lags: [], kg: 0, record: 0, lastCount: 0, said: false, beat: false, ready: null };
  }
  if (Number.isFinite(ev.countedAt) && Number.isFinite(ev.tFar)) setRun.lags.push(ev.countedAt - ev.tFar);
  if (!ctx) return;
  // the person's numbers, once the log knows the exercise (the set's first reps can come in before it does); events
  // that come in meanwhile wait for the same look-up
  const run = setRun;
  run.ready ??= (async () => {
    const w = await weightNow(ev.exercise).catch(() => null);
    Object.assign(run, { kg: toKg(w), unit: ctx.unit, record: recordReps(ctx.history, toKg(w)), lastCount: ctx.last?.counts[ev.set - 1] ?? 0 });
  })();
  await run.ready;
  if (setRun !== run) return;
  const n = st.count;
  if (setRun.record > 0 && n > setRun.record && !setRun.beat) {
    // the set beats the record: said and shown once
    setRun.beat = true;
    const at = setRun.kg > 0 ? ` at ${weightText({ value: setRun.kg, unit: 'kg' }, setRun.unit)}` : '';
    cheer = { t: st.t, main: 'New record', sub: `${n} reps${at}: more than any set before (${setRun.record}).` };
    words = { ...words, say: 'New record' };
    celebrate();
    return;
  }
  // repLine's "new best" counts every earlier set, lighter ones too: the record here is at this weight or heavier
  if (/best/i.test(words?.say ?? '')) words = { ...words, say: null };
  const kind = setRun.said ? null : oneMore(n, { record: setRun.record, lastCount: setRun.lastCount });
  if (kind) {
    setRun.said = true;
    const w = oneMoreWords(kind, setRun);
    // the target reached in the same rep: both are said ("Target reached. One more for a record")
    const reached = words?.main === 'Target reached' && words.say;
    words = { ...words, sub: w.sub, say: reached ? `${words.say}. ${w.say}` : w.say };
  }
}

// a short celebration on the ring (none of its motion with prefers-reduced-motion: app.css)
function celebrate() {
  if (!el) return;
  el.box.classList.remove('record');
  void el.box.offsetWidth;
  el.box.classList.add('record');
  clearTimeout(celebrate.timer);
  celebrate.timer = setTimeout(() => el?.box.classList.remove('record'), 2400);
}

/** The end of a session (camera stopped): the set under way is closed (and saved when long enough). */
export function finishReps() {
  for (const ev of counter.finish()) handleEvent(ev);
  renderRepCounter();
}

// A counted rep's phases: named by the way its exercise goes (the most common way over its last reps), shown, and
// compared with the target.
function noteTempo(ev) {
  const list = dirs.get(ev.exercise) ?? [];
  list.push(movementDirection(poseAt(ev.timing.t0), poseAt(ev.timing.t1)));
  if (list.length > 5) list.shift();
  dirs.set(ev.exercise, list);
  const dir = usualDirection(list), w = phaseWords(dir);
  const fault = tempoFault(asTempo(ev.timing, dir), target);
  tempo = {
    exercise: ev.exercise, set: ev.set, n: ev.n, text: formatTiming(ev.timing, w), ok: target ? !fault : null,
    out: ev.timing.out, back: ev.timing.back, words: w,
  };
  if (fault) {
    const cue = tempoCue(fault, dir);
    tempoNote = { t: ev.timing.t3, cue, text: `${fault.value.toFixed(1)} s, aim ${fault.target} s` };
    if (voice) speak(cue);
  }
  shownKey = '';
}

const deg = (v) => (Number.isFinite(v) ? `${Math.round(v)}°` : '–');
const secs = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} s` : '–');
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const median = (a) => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : NaN; };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// "knee 70°, aim 95°"
function missText(m) {
  const part = PART[m.joint] ?? '';
  if (m.grade === 'still') return `${part} moved ${deg(Math.abs(m.value))}`;
  const aim = m.grade === 'return' ? 'start' : m.grade === 'back' ? 'usual' : m.drift ? 'first reps' : 'aim';
  return `${part} ${deg(m.value)}, ${aim} ${deg(m.target)}`;
}

/** Shows the counter's state (cheap when nothing changed: call it at the display rate). */
export function renderRepCounter() {
  if (!el) return;
  const s = counter.state(), active = s.count > 0, done = s.done.length;
  const slot = known.get(s.exercise), ctx = slot?.ctx ?? null, goal = ctx?.target?.reps ?? 0;
  if (s.track?.reps.length) lastTrack = { ...s.track, exercise: s.exercise, name: nameOf(slot) };
  const count = active ? s.count : done ? s.done[done - 1] : 0;   // the set just finished stays up until the next one starts
  let label = '';
  if (s.exercise) {
    label = `Set ${active ? s.set : Math.max(1, done)}${ctx?.target ? ` of ${Math.max(ctx.target.sets, active ? s.set : done)}` : ''}`;
    if (active && s.bySide.left >= 2 && s.bySide.right >= 2) label += ` · left ${s.bySide.left}, right ${s.bySide.right}`;
    if (!active && done) label += ' done';
  }
  const exercise = s.exercise ? (nameOf(slot) || `Exercise ${s.exercise}${s.label ? ` · ${s.label}` : ''}`) : '';
  // what the coach says: what kept the last rep from being full, a tip on it, a tempo tip, else the set's progress
  // (a rep counted together with others, such as a shallow one the next rep confirmed, from when it was counted)
  const graded = active && s.graded && s.t - (s.graded.countedAt ?? s.graded.t) < NOTE_SHOWN ? s.graded : null;
  const tipNow = tip && s.t - tip.t < NOTE_SHOWN ? tip : null;
  const tNote = tempoNote && s.t - tempoNote.t < NOTE_SHOWN ? tempoNote : null;
  const cheerNow = active && cheer && s.t - cheer.t < NOTE_SHOWN ? cheer : null;
  let main = '', sub = '', note = '', tone = '';
  if (cheerNow) {
    main = cheerNow.main; sub = cheerNow.sub;
  } else if (graded) {
    main = graded.cue; sub = `Counted, not full · ${missText(graded)}`; note = `Rep ${graded.n} not full: ${graded.cue}`; tone = 'warn';
  } else if (tipNow) {
    main = tipNow.cue; tone = 'warn';
    sub = `Counted, but less than your first reps: ${PART[tipNow.vs.joint]} ${deg(tipNow.vs.far)}, first ${deg(tipNow.vs.first.far)}`;
  } else if (tNote) {
    main = tNote.cue; sub = tNote.text; tone = 'warn';
  } else if (advice) {
    // the camera set-up keeps the app from counting: what to do, and why
    main = advice.act; sub = `${cap(advice.why)}.`; tone = advice.level;
  } else if (active) {
    ({ main, sub } = words && !words.set ? words : repLine(ctx, { count: s.count, setNo: s.set }));
    if (s.count <= 3 && ctx) sub = startLine(ctx) || sub;
    // a common exercise the app thinks it sees: confirmed on the card, then followed
    if (!ctx && slot?.entry?.ask && slot.entry.name) sub = `Looks like: ${slot.entry.name.toLowerCase()}. Confirm it on the card after the set.`;
  } else if (done && rested && words?.set) {
    main = `Rest ${clock(Math.max(0, s.t - rested.t))}`; sub = words.sub;
  } else if (s.pending && !s.exercise) {
    main = 'First rep seen'; sub = 'The count starts with the second one alike.';
  } else {
    main = 'Ready'; sub = 'Start moving: two reps alike start the count.';
  }
  // the last rep in numbers: pace against the set's average, range against the first reps, tempo
  const tr = lastTrack?.exercise === s.exercise ? lastTrack : null, reps = tr?.reps ?? [], last = reps[reps.length - 1];
  const durs = reps.map((r) => r.duration).filter(Number.isFinite), avg = mean(durs);
  const tOk = tempo && tempo.exercise === s.exercise && (active || done) ? tempo : null;
  // the ghost: the best set's count at this moment of the set (with the same delay from a rep to its count)
  const ghost = active && ctx?.ghost && setRun?.key === `${s.exercise}:${s.set}` && Number.isFinite(setRun.far)
    ? ghostCount(ctx.ghost, s.t - setRun.far - (median(setRun.lags) || 0)) : null;
  const ghostOf = goal || Math.max(ctx?.ghost?.count ?? 0, count);
  // the pace: this rep's time against the usual time per rep
  const usual = ctx?.usual, pace = active && usual > 0 && Number.isFinite(last?.duration) ? last.duration / usual : null;
  const key = [exercise, count, goal, label, main, sub, tone, active, last?.far, last?.duration, avg, tOk?.n, tOk?.ok, s.done.join(), s.others.length, ghost, ghostOf, pace].join('|');
  if (key !== shownKey) {
    shownKey = key;
    el.exercise.textContent = exercise;
    el.label.textContent = label || 'Ready';
    // only when it changes: a screen reader announces the count (aria-live) once per rep, not at every redraw
    if (el.count.textContent !== String(count)) el.count.textContent = String(count);
    el.count.dataset.len = String(String(count).length);
    el.of.textContent = goal ? `of ${goal}` : count === 1 ? 'rep' : 'reps';
    el.arc.style.strokeDasharray = `${RING * Math.min(1, goal ? count / goal : 0)} ${RING}`;
    el.box.classList.toggle('reached', goal > 0 && count >= goal);
    if (el.ghost) {
      el.ghost.style.display = ghost != null ? '' : 'none';
      el.ghost.style.strokeDasharray = `${RING_GHOST * Math.min(1, ghost != null && ghostOf ? ghost / ghostOf : 0)} ${RING_GHOST}`;
      el.ghost.dataset.count = ghost ?? '';
      el.ghost.querySelector('title').textContent = ghost != null ? `Your best set (${ctx.ghost.count}) was at ${ghost} by now` : '';
    }
    if (el.paceBar) {
      el.paceBar.hidden = pace == null;
      if (pace != null) {
        el.paceFill.style.width = `${Math.round(100 * Math.min(1, pace / 2))}%`;
        el.paceBar.dataset.tone = pace > 1.25 ? 'slow' : pace < 0.8 ? 'fast' : 'usual';
        el.paceBar.title = `This rep ${last.duration.toFixed(1)} s, your usual ${usual.toFixed(1)} s`;
        el.paceBar.setAttribute('aria-label', el.paceBar.title);
      }
    }
    el.line.textContent = main;
    el.line.dataset.tone = tone;
    el.sub.textContent = sub;
    el.miss.textContent = note;
    el.pace.textContent = secs(last?.duration);
    el.paceD.textContent = pace != null ? `usual ${usual.toFixed(1)} s` : durs.length >= 2 ? `average ${avg.toFixed(1)} s` : 'per rep';
    el.rangeK.textContent = tr ? cap(PART[tr.joint]) : 'Range';
    el.range.textContent = deg(last?.far);
    el.rangeD.textContent = tr ? `first reps ${deg(tr.first.far)}` : '';
    el.rangeD.classList.toggle('warn', last?.ratio < (tr?.warn ?? 0));
    el.tempoK.textContent = tOk ? `${cap(tOk.words.out)} / ${tOk.words.back}` : 'Tempo';
    el.tempoV.textContent = tOk ? `${tOk.out.toFixed(1)} / ${tOk.back.toFixed(1)}` : '–';
    el.tempoD.textContent = tOk ? (tOk.ok === true ? 'on target' : tOk.ok === false ? 'off target' : 'seconds') : '';
    const earlier = active ? s.done : s.done.slice(0, -1), lines = [];
    if (earlier.length) lines.push(`Earlier sets: ${earlier.join(' · ')}`);
    for (const e of s.others) lines.push(`${nameOf(known.get(e.n)) || `Exercise ${e.n} (${e.label})`}: ${e.total}`);
    el.sets.textContent = lines.join(' · ');
    const r = s.last, parts = [];
    if (active && r) {
      if (Number.isFinite(r.duration)) parts.push(`${r.duration.toFixed(1)} s`);
      if (r.key) parts.push(`${JOINT[r.key] ?? r.key} ${deg(r.from)} → ${deg(r.to)}`);
      if (r.unclear && !r.cue) parts.push('not seen clearly enough to grade');
    }
    el.detail.textContent = parts.length ? `Last rep: ${parts.join(' · ')}` : '';
    if (el.tempo) {
      el.tempo.textContent = tOk ? `Rep ${tOk.n}: ${tOk.text}` : '';
      el.tempo.classList.toggle('ok', tOk?.ok === true);
    }
    el.box.classList.toggle('idle', !active);
  }
  drawPlot(tr);
}

// The set as a plot: each rep's range as a share of the first reps' (with the line a rep must reach), and its time
// against the set's average. Drawn only while Details is open, and only when the set changed.
function drawPlot(tr) {
  if (!el.plot || !document.body.classList.contains('details-open')) return;
  const reps = tr?.reps ?? [], key = `${tr?.exercise}|${tr?.name}|${reps.length}|${reps[reps.length - 1]?.far}|${reps[reps.length - 1]?.duration}`;
  if (key === plotKey) return;
  plotKey = key;
  const g = el.plot.getContext('2d'), W = el.plot.width, H = el.plot.height, css = getComputedStyle(document.documentElement);
  const col = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  const lime = col('--accent', '#b5f23d'), cyan = col('--accent-2', '#6ee7f3'), amber = col('--warn', '#ffc857'), muted = col('--muted', '#9aa7bd'), line = col('--line', '#26324a');
  g.clearRect(0, 0, W, H);
  g.font = '500 22px Inter, system-ui, sans-serif';   // the canvas is shown at about half its size on a phone
  g.textBaseline = 'middle';
  const part = tr ? PART[tr.joint] : 'range';
  el.plotTitle.textContent = tr?.name ? `${tr.name}: each rep against your first reps` : 'Each rep against your first reps';
  if (!reps.length) {
    g.fillStyle = muted;
    g.textAlign = 'center';
    g.fillText('The reps of the set appear here as you do them.', W / 2, H / 2);
    el.plotNote.textContent = '';
    return;
  }
  const L = 84, R = W - 12, top = 44, mid = 236, bot = H - 22, n = Math.max(reps.length, 8), step = (R - L) / n, bw = Math.min(48, step * 0.62);
  // range: 0 … 125% of the first reps
  const y = (v) => mid - (mid - top) * Math.min(1.25, Math.max(0, v)) / 1.25;
  g.strokeStyle = line; g.lineWidth = 1;
  g.beginPath(); g.moveTo(L, mid + 0.5); g.lineTo(R, mid + 0.5); g.stroke();
  for (const [v, text, dash, c] of [[1, '100%', [], cyan], [tr.limit, `${Math.round(100 * tr.limit)}%`, [5, 5], amber]]) {
    g.strokeStyle = c; g.setLineDash(dash);
    g.beginPath(); g.moveTo(L, y(v)); g.lineTo(R, y(v)); g.stroke();
    g.setLineDash([]); g.fillStyle = c; g.textAlign = 'right';
    g.fillText(text, L - 6, y(v));
  }
  reps.forEach((r, i) => {
    const x = L + step * (i + 0.5), v = Number.isFinite(r.ratio) ? r.ratio : 1;
    g.fillStyle = v < tr.warn ? amber : lime;
    g.fillRect(x - bw / 2, y(v), bw, mid - y(v));
    g.fillStyle = muted; g.textAlign = 'center';
    g.fillText(String(r.n), x, mid + 18);
  });
  // time per rep, against the set's average
  const durs = reps.map((r) => r.duration), have = durs.filter(Number.isFinite);
  if (have.length >= 2) {
    const avg = mean(have), hi = Math.max(...have, 1.3 * avg), lo = Math.min(...have, 0.7 * avg), ty = (v) => bot - (bot - (mid + 76)) * (v - lo) / Math.max(hi - lo, 1e-6);
    g.strokeStyle = line; g.setLineDash([5, 5]);
    g.beginPath(); g.moveTo(L, ty(avg)); g.lineTo(R, ty(avg)); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = cyan; g.lineWidth = 3; g.beginPath();
    let pen = false;
    durs.forEach((d, i) => { if (!Number.isFinite(d)) return; const x = L + step * (i + 0.5); if (pen) g.lineTo(x, ty(d)); else g.moveTo(x, ty(d)); pen = true; });
    g.stroke();
    g.fillStyle = cyan;
    durs.forEach((d, i) => { if (Number.isFinite(d)) { g.beginPath(); g.arc(L + step * (i + 0.5), ty(d), 5, 0, 2 * Math.PI); g.fill(); } });
    g.fillStyle = muted; g.textAlign = 'right';
    g.fillText(`${avg.toFixed(1)} s`, L - 6, ty(avg));
  }
  g.fillStyle = muted; g.textAlign = 'left';
  g.fillText(`range of the ${part}, against the first reps`, L, 16);
  g.fillText('time per rep', L, mid + 52);
  // in words: the rep furthest from the first reps, and the pace
  const worst = reps.filter((r) => Number.isFinite(r.ratio)).reduce((a, r) => (!a || Math.abs(r.ratio - 1) > Math.abs(a.ratio - 1) ? r : a), null);
  const notes = [];
  if (worst) {
    notes.push(Math.abs(worst.ratio - 1) < 0.08 ? `Every rep within 8% of your first reps (${part} ${deg(tr.first.far)}).`
      : `Biggest difference: rep ${worst.n} at ${Math.round(100 * worst.ratio)}% of your first reps (${part} ${deg(worst.far)}, first ${deg(tr.first.far)}).`);
  }
  if (have.length >= 3) {
    const avg = mean(have), slow = reps.reduce((a, r) => (Number.isFinite(r.duration) && (!a || r.duration > a.duration) ? r : a), null);
    notes.push(`Pace: ${avg.toFixed(1)} s per rep on average, slowest rep ${slow.n} (${slow.duration.toFixed(1)} s).`);
  }
  notes.push(`Every rep counts; it is full from ${Math.round(100 * tr.limit)}% of the first reps' range (dashed line).`);
  el.plotNote.textContent = notes.join(' ');
}

/**
 * The angles the counter is fed: '3d' (true 3D joint angles: the counter's COUNTER_3D options, names from
 * EXERCISES_3D) or '2d' (the frame's own angles, the default). Set when a pose model is loaded (pose.js
 * initPoseDetector); a change recreates the counter and counts from zero, as Reset does (a set under way is dropped).
 */
export function setCounterPath(path) {
  const on = path === '3d';
  if (on === store.counter3D) return;
  store.counter3D = on;
  counter = on ? createRepCounter(COUNTER_3D) : createRepCounter();
  resetReps();
}

/** Count from zero (new session, new recording, or the reset button). */
export function resetReps() {
  counter.reset();
  resetWorkoutRun();
  poses = [];
  dirs = new Map();
  known = new Map();
  tempo = tempoNote = words = rested = lastTrack = tip = null;
  saidCount = naming = setRun = cheer = null;
  cameraCoach.reset();
  coachKnow = advice = null;
  shownKey = plotKey = '';
  renderRepCounter();
}

/** The training panel (and with it the training screen: the video replaces the home screen) on or off. */
export function showRepCounter(on) {
  if (el) el.box.hidden = !on;
  if (!on) { coachOn = false; advice = null; }
  document.body.classList.toggle('running', !!on);
}
