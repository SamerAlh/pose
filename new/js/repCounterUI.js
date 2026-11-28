// js/repCounterUI.js
// The live rep count over the video: the reps of the current set in large type, the set number, the last rep's
// duration and the range of the angle that drives the movement, and earlier sets; optionally each count is spoken.
// Fed by the detection loop (pose.js) and the frame-by-frame video analysis (videoAnalysis.js).

import { createRepCounter } from './repCounter.js';
import { angleConfidence } from './angles.js';

const counter = createRepCounter();
const JOINT = {
  AL: 'left shoulder', AR: 'right shoulder', EL: 'left elbow', ER: 'right elbow', HL: 'left hip', HR: 'right hip',
  KL: 'left knee', KR: 'right knee', TL: 'trunk', TR: 'trunk',
};
const VOICE_KEY = 'poseTracker.repVoice';
let el = null, shownKey = '', voice = false;

export function initRepCounterUI() {
  const byId = (id) => document.getElementById(id);
  el = {
    box: byId('repCounter'), count: byId('repCount'), label: byId('repLabel'), detail: byId('repDetail'),
    sets: byId('repSets'), voice: byId('repVoiceBtn'), reset: byId('repResetBtn'),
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
  paintVoice();
  renderRepCounter();
}

function paintVoice() {
  el.voice.textContent = voice ? '🔊' : '🔈';
  el.voice.setAttribute('aria-pressed', String(voice));
  el.voice.title = voice ? 'Counts are spoken: click for silence' : 'Speak each count out loud';
}

function speak(text) {
  try {
    speechSynthesis.cancel();   // a count never waits behind an older one
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.15;
    speechSynthesis.speak(u);
  } catch { /* no speech available */ }
}

/** One analysed frame: its own time (s), the angles measured in it and the pose (null when nobody was found). */
export function noteRepFrame(t, angles, pose) {
  const rep = counter.push(t, pose ? angles : null, pose ? angleConfidence(pose) : null);
  if (!rep) return;
  if (voice) speak(String(counter.state().count));
  if (el) {
    el.box.classList.remove('bump');
    void el.box.offsetWidth;   // restart the animation
    el.box.classList.add('bump');
  }
}

const deg = (v) => (Number.isFinite(v) ? `${Math.round(v)}°` : '–');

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
  } else {
    label = 'reps · ready';
  }
  const earlier = active ? s.done : s.done.slice(0, -1);
  const sets = earlier.length ? `Earlier sets: ${earlier.join(' · ')}` : '';
  const key = [count, label, detail, sets, active].join('|');
  if (key === shownKey) return;
  shownKey = key;
  el.count.textContent = String(count);
  el.label.textContent = label;
  el.detail.textContent = detail;
  el.sets.textContent = sets;
  el.box.classList.toggle('idle', !active);
}

/** Count from zero (new session, new recording, or the ↺ button). */
export function resetReps() {
  counter.reset();
  shownKey = '';
  renderRepCounter();
}

export function showRepCounter(on) {
  if (el) el.box.hidden = !on;
}
