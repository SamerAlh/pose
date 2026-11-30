// js/repCounterUI.js
// The live rep count over the video: the exercise being counted (its number and the body parts that move), the reps
// of its current set in large type, the set number, the last rep's duration and range, its tempo (each phase in
// seconds: "down 2.1 · hold 0.4 · up 1.2 s"), earlier sets and exercises, and, for a movement that did not count, why
// ("Go lower", "Lower your arms fully", "Keep your back straight"). With a target tempo set (⏱), a rep that rushes a
// phase or cuts a pause short still counts, and gets a tip ("Slower on the way down").
// Counts, tips and new exercises can be spoken. Fed by the detection loop (pose.js) and the frame-by-frame video
// analysis (videoAnalysis.js).

import { createRepCounter } from './repCounter.js';
import { noteSetDone, noteWorkoutRep, resetWorkoutRun } from './workoutUI.js';
import { angleConfidence } from './angles.js';
import {
  loadTarget, saveTarget, targetText, movementDirection, usualDirection, phaseWords, asTempo, tempoFault, tempoCue,
  formatTiming, TEMPO_PARTS,
} from './tempo.js';

const counter = createRepCounter();
const JOINT = {
  AL: 'left shoulder', AR: 'right shoulder', EL: 'left elbow', ER: 'right elbow', HL: 'left hip', HR: 'right hip',
  KL: 'left knee', KR: 'right knee', TL: 'trunk', TR: 'trunk',
};
const PART = { A: 'shoulder', E: 'elbow', H: 'hip', K: 'knee', T: 'trunk' };
const NOTE_SHOWN = 4;   // s a "not counted" or tempo note stays up
const VOICE_KEY = 'poseTracker.repVoice';
const POSE_PARTS = new Set(['nose', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist',
  'right_wrist', 'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle']);
let el = null, shownKey = '', voice = false, target = loadTarget();
// recent poses (which way a movement goes), each exercise's last directions, the last rep's tempo and tempo tip
let poses = [], dirs = new Map(), tempo = null, tempoNote = null;

export function initRepCounterUI() {
  const byId = (id) => document.getElementById(id);
  el = {
    box: byId('repCounter'), exercise: byId('repExercise'), count: byId('repCount'), label: byId('repLabel'),
    detail: byId('repDetail'), tempo: byId('repTempo'), sets: byId('repSets'), miss: byId('repMiss'),
    voice: byId('repVoiceBtn'), reset: byId('repResetBtn'), tempoBtn: byId('repTempoBtn'), panel: byId('repTempoPanel'),
    save: byId('tempoSave'), off: byId('tempoOff'), inputs: Object.fromEntries(TEMPO_PARTS.map((k) => [k, byId(`tempo_${k}`)])),
  };
  if (!el.box) { el = null; return; }
  const canSpeak = 'speechSynthesis' in window;
  try { voice = canSpeak && localStorage.getItem(VOICE_KEY) === '1'; } catch { /* storage blocked */ }
  el.voice.hidden = !canSpeak;
  el.voice.addEventListener('click', () => {
    voice = !voice;
    try { localStorage.setItem(VOICE_KEY, voice ? '1' : '0'); } catch { /* this session only */ }
    if (voice) speak('Counting out loud'); else speechSynthesis.cancel();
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
  el.voice.textContent = voice ? '🔊' : '🔈';
  el.voice.setAttribute('aria-pressed', String(voice));
  el.voice.title = voice ? 'Counts and tips are spoken: click for silence' : 'Speak counts and tips out loud';
}

function paintTarget() {
  if (!el?.tempoBtn) return;
  el.tempoBtn.textContent = target ? `⏱ ${targetText(target)}` : '⏱';
  el.tempoBtn.setAttribute('aria-pressed', String(!!target));
  el.tempoBtn.title = target
    ? `Target tempo ${targetText(target)} (s down, bottom, up, top): click to change`
    : 'Set a target tempo (seconds down, at the bottom, up, at the top)';
}

function speak(text) {
  try {
    speechSynthesis.cancel();   // a count never waits behind an older one
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.15;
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
  if (ev) handleEvent(ev);
}

function handleEvent(ev) {
  if (ev.kind === 'tempo') { noteTempo(ev); return; }
  if (ev.kind === 'set') {
    // the set card (saved on this device; camera only)
    if (voice) speak(`Set ${ev.set} done. ${ev.count} reps.`);
    noteSetDone(ev, usualDirection(dirs.get(ev.exercise) ?? []));
    return;
  }
  if (ev.kind === 'miss') {
    if (voice) speak(ev.cue);
    flash('missed');
    return;
  }
  noteWorkoutRep(ev);
  if (voice) {
    const n = String(counter.state().count);
    speak(ev.newExercise ? `New exercise. ${n}` : ev.backTo ? `Exercise ${ev.exercise} again. ${n}` : n);
  }
  flash('bump');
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
  const dir = usualDirection(list), words = phaseWords(dir);
  const fault = tempoFault(asTempo(ev.timing, dir), target);
  tempo = { exercise: ev.exercise, set: ev.set, n: ev.n, text: formatTiming(ev.timing, words), ok: target ? !fault : null };
  if (fault) {
    const cue = tempoCue(fault, dir);
    tempoNote = { t: ev.timing.t3, text: `⏱ ${cue} · ${fault.value.toFixed(1)} s, aim ${fault.target} s` };
    if (voice) speak(cue);
  }
}

const deg = (v) => (Number.isFinite(v) ? `${Math.round(v)}°` : '–');

// "Go lower · knee 70°, aim 95°"
function missText(m) {
  const part = PART[m.joint] ?? '';
  if (m.fault === 'still') return `${m.cue} · ${part} moved ${deg(Math.abs(m.value))}`;
  const aim = m.fault === 'return' ? 'start' : m.fault === 'back' ? 'usual' : 'aim';
  return `${m.cue} · ${part} ${deg(m.value)}, ${aim} ${deg(m.target)}`;
}

/** Shows the counter's state (cheap when nothing changed: call it at the display rate). */
export function renderRepCounter() {
  if (!el) return;
  const s = counter.state(), active = s.count > 0, done = s.done.length;
  let count = s.count, label = `${s.count === 1 ? 'rep' : 'reps'} · set ${s.set}`, detail = '';
  if (active) {
    // alternating sides: each side's own count too
    if (s.bySide.left >= 2 && s.bySide.right >= 2) label += ` · left ${s.bySide.left}, right ${s.bySide.right}`;
    const r = s.last, parts = [];
    if (Number.isFinite(r.duration)) parts.push(`${r.duration.toFixed(1)} s`);
    if (r.key) parts.push(`${JOINT[r.key] ?? r.key} ${deg(r.from)} → ${deg(r.to)}`);
    detail = parts.join(' · ');
  } else if (done) {
    count = s.done[done - 1];   // the set just finished stays up until the next one starts
    label = `reps · set ${done} done`;
  } else if (s.pending && !s.exercise) {
    label = 'first rep seen · counting from the 2nd';
  } else {
    label = 'reps · ready';
  }
  const exercise = s.exercise ? `Exercise ${s.exercise}${s.label ? ` · ${s.label}` : ''}` : '';
  const earlier = active ? s.done : s.done.slice(0, -1);
  const lines = [];
  if (earlier.length) lines.push(`Earlier sets: ${earlier.join(' · ')}`);
  for (const e of s.others) lines.push(`Exercise ${e.n} (${e.label}): ${e.total}`);
  // the last rep's tempo, while its exercise's set is on (or just finished)
  const tempoLine = tempo && tempo.exercise === s.exercise && (active || done)
    ? `⏱ #${tempo.n} ${tempo.text}${tempo.ok === true ? ' ✓' : ''}` : '';
  // the newest note: a movement that did not count, or a rep off the target tempo
  const missNote = s.miss && s.t - s.miss.t < NOTE_SHOWN && (!s.last || s.miss.t > s.last.t) ? { t: s.miss.t, text: `✗ Not counted: ${missText(s.miss)}` } : null;
  const tNote = tempoNote && s.t - tempoNote.t < NOTE_SHOWN ? tempoNote : null;
  const note = missNote && (!tNote || missNote.t >= tNote.t) ? missNote.text : tNote?.text ?? '';
  const key = [exercise, count, label, detail, tempoLine, lines.join('|'), note, active].join('|');
  if (key === shownKey) return;
  shownKey = key;
  el.exercise.textContent = exercise;
  el.count.textContent = String(count);
  el.label.textContent = label;
  el.detail.textContent = detail;
  if (el.tempo) {
    el.tempo.textContent = tempoLine;
    el.tempo.classList.toggle('ok', tempo?.ok === true);
  }
  el.sets.textContent = lines.join(' · ');
  el.miss.textContent = note;
  el.box.classList.toggle('idle', !active);
}

/** Count from zero (new session, new recording, or the ↺ button). */
export function resetReps() {
  counter.reset();
  resetWorkoutRun();
  poses = [];
  dirs = new Map();
  tempo = null;
  tempoNote = null;
  shownKey = '';
  renderRepCounter();
}

export function showRepCounter(on) {
  if (el) el.box.hidden = !on;
}
