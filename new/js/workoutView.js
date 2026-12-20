// js/workoutView.js
// The workout screen. "This workout": the workout under way (or the last one), exercise by exercise: every set with
// its reps and weight (tap ✎ to correct or delete), the total, what changed since the last workout with the same
// exercise, records, and at most two suggestions (coach.js). "History": each exercise's workouts and records, and the
// backup: the whole log saved to a file, or loaded back from one (a new phone, a cleared browser; the log stays on
// this device otherwise). Who is training and the unit (kg or lb) can be switched here, and the workout finished.

import * as log from './trainingLog.js';
import { byExercise, summarize, changes, records, suggestions, kgText } from './coach.js';
import { phaseWords } from './tempo.js';
import { downloadFile } from './utils.js';
import { toast } from './toast.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const JOINT = { A: 'shoulder', E: 'elbow', H: 'hip', K: 'knee', T: 'trunk' };
const BACKUP_KEY = 'poseTracker.lastBackup';
const MAX_BACKUP_MB = 50;
let el = null, tab = 'now', profile = null, editing = null;

function node(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function button(text, onClick, cls) {
  const b = node('button', text, cls);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

const day = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export function initWorkoutView() {
  const byId = (id) => document.getElementById(id);
  el = {
    overlay: byId('workoutOverlay'), title: byId('workoutTitle'), body: byId('workoutBody'), profile: byId('workoutProfile'),
    unit: byId('workoutUnit'), now: byId('workoutTabNow'), history: byId('workoutTabHistory'), file: byId('workoutRestoreFile'),
    close: byId('workoutClose'), open: byId('workoutBtn'),
  };
  if (!el.overlay) { el = null; return; }
  el.close.addEventListener('click', () => {
    el.overlay.style.display = 'none';
    window.dispatchEvent(new Event('workoutclosed'));   // the home screen shows the log's new state
  });
  el.now.addEventListener('click', () => { tab = 'now'; render(); });
  el.history.addEventListener('click', () => { tab = 'history'; render(); });
  el.open?.addEventListener('click', () => openWorkout('now'));
  el.file?.addEventListener('change', () => {
    const file = el.file.files?.[0];
    el.file.value = '';   // the same file can be chosen again
    if (file) restore(file);
  });
  el.unit.addEventListener('click', async () => {
    profile.unit = profile.unit === 'kg' ? 'lb' : 'kg';
    await log.saveProfile(profile);
    render();
  });
  el.profile.addEventListener('change', async () => {
    let id = el.profile.value;
    if (id === '+') {
      const name = window.prompt('Name of the person training');
      if (name?.trim()) id = (await log.addProfile(name)).id;
      else id = profile.id;
    }
    log.chooseProfile(id);
    render();
    window.dispatchEvent(new Event('traininglogchange'));
  });
}

/** Show the workout screen: 'now' (this workout) or 'history'. */
export async function openWorkout(which = 'now') {
  if (!el) return;
  tab = which;
  el.overlay.style.display = 'block';
  await render();
}

async function render() {
  profile = await log.currentProfile();
  const list = await log.profiles();
  el.profile.replaceChildren(...list.map((p) => new Option(p.name, p.id, false, p.id === profile.id)), new Option('Add someone…', '+'));
  el.unit.textContent = profile.unit;
  el.now.setAttribute('aria-pressed', String(tab === 'now'));
  el.history.setAttribute('aria-pressed', String(tab === 'history'));
  el.body.replaceChildren(node('div', 'Loading…', 'hint'));
  const content = tab === 'now' ? await renderNow() : await renderHistory();
  el.body.replaceChildren(...content);
}

// the workout under way, or the profile's last one
async function lastSession() {
  return (await log.sessionsOf(profile.id))[0] ?? null;
}

// summaries of the earlier workouts with an exercise (newest first), before a given time
async function earlier(exerciseId, before) {
  const sets = (await log.setsOfExercise(exerciseId)).filter((s) => s.time < before);
  const bySession = new Map();
  for (const s of sets) { if (!bySession.has(s.sessionId)) bySession.set(s.sessionId, []); bySession.get(s.sessionId).push(s); }
  return [...bySession.values()].map((g) => summarize(g)).sort((a, b) => b.time - a.time);
}

function setLine(s) {
  const parts = [`${s.count} ${s.count === 1 ? 'rep' : 'reps'}${s.weight ? ` × ${log.weightText(s.weight, profile.unit)}` : ''}`];
  if (s.tempo) {
    const w = phaseWords(s.tempo.dir), f = (v) => (isNum(v) ? v.toFixed(1) : '–');
    parts.push(`⏱ ${w.out} ${f(s.tempo.out)}${s.tempo.hold >= 0.2 ? ` · hold ${f(s.tempo.hold)}` : ''} · ${w.back} ${f(s.tempo.back)} s`);
  }
  if (s.depth) parts.push(`${JOINT[s.depth.joint]} ${s.depth.deg}°${log.pathOf(s) === '3d' ? ' (3D)' : ''}`);
  if (s.missed?.length) parts.push(`${s.missed.length} not counted`);
  if (s.full < s.counted) parts.push(`${s.full} full`);
  return parts.join(' · ');
}

// a set's row, or its editor (reps, weight, delete)
function setRow(s, i, rerender) {
  const row = node('div', null, 'workout-set');
  if (editing !== s.id) {
    row.append(node('span', `Set ${i + 1}`, 'workout-set-no'), node('span', setLine(s), 'workout-set-text'),
      button('✎', () => { editing = s.id; rerender(); }, 'workout-edit'));
    return row;
  }
  const reps = node('input');
  Object.assign(reps, { type: 'number', min: 0, max: 999, value: s.count, inputMode: 'numeric' });
  reps.setAttribute('aria-label', 'Reps');
  const w = node('input');
  const shown = s.weight ? (s.weight.unit === profile.unit ? s.weight.value : log.toKg(s.weight) / (profile.unit === 'lb' ? log.KG_PER_LB : 1)) : '';
  Object.assign(w, { type: 'number', min: 0, max: 1000, step: 0.5, value: shown === '' ? '' : +(+shown).toFixed(2), placeholder: 'none', inputMode: 'decimal' });
  w.setAttribute('aria-label', `Weight in ${profile.unit}`);
  row.append(node('span', `Set ${i + 1}`, 'workout-set-no'), reps, node('span', 'reps ×'), w, node('span', profile.unit),
    button('Save', async () => {
      const r = parseInt(reps.value, 10), v = parseFloat(w.value);
      if (Number.isFinite(r) && r >= 0) s.count = r;
      s.weight = v > 0 ? { value: v, unit: profile.unit } : null;
      await log.saveSet(s);
      editing = null;
      rerender();
    }),
    button('Delete', async () => {
      if (!window.confirm('Delete this set from the log?')) return;
      await log.deleteSet(s.id);
      editing = null;
      rerender();
    }, 'workout-delete'),
    button('Cancel', () => { editing = null; rerender(); }));
  return row;
}

async function renderNow() {
  const session = await lastSession();
  if (!session) {
    el.title.textContent = 'This workout';
    const restoreRow = node('div', null, 'workout-actions');
    restoreRow.append(node('span', 'A log from another phone?', 'hint'), button('⬆ Load a backup', chooseBackup, 'workout-restore'));
    return [node('p', 'No workout yet. When the camera counts a set, it is saved here with its reps and weight.', 'hint'), restoreRow];
  }
  const sets = await log.setsOfSession(session.id);
  if (!sets.length) return [node('p', 'No sets in this workout yet.', 'hint')];
  const out = [];
  const minutes = Math.max(1, Math.round(((session.end ?? session.start) - session.start) / 60000));
  el.title.textContent = session.finished ? 'Last workout' : 'This workout';
  out.push(node('p', `${day(session.start)}, ${clock(session.start)} · ${minutes} min · ${sets.length} sets`, 'hint'));
  const exercises = new Map((await log.exercisesOf(profile.id)).map((e) => [e.id, e]));
  for (const g of byExercise(sets)) {
    const box = node('section', null, 'workout-exercise');
    const ex = g.exerciseId ? exercises.get(g.exerciseId) : null;
    const head = node('div', null, 'workout-exercise-head');
    head.append(node('h3', ex?.name ?? `Exercise ${g.sets[0].exerciseNo} · ${g.label}`));
    if (!ex) head.append(nameControl(g));
    box.append(head);
    g.sets.forEach((s, i) => box.append(setRow(s, i, render)));
    const now = summarize(g.sets);
    box.append(node('div', `Total: ${now.reps} reps in ${now.sets} ${now.sets === 1 ? 'set' : 'sets'}`
      + (now.volumeKg > 0 ? ` · volume ${kgText(now.volumeKg, profile.unit)}` : ''), 'workout-total'));
    if (ex) {
      const history = await earlier(ex.id, g.sets[0].time), before = history[0] ?? null;
      if (before) {
        const line = node('div', `Last time (${day(before.time)}): ${before.counts.join(', ')}${before.topKg > 0 ? ` × ${kgText(before.topKg, profile.unit)}` : ' reps'}`, 'workout-last');
        box.append(line);
        const ch = changes(now, before, profile.unit);
        if (ch.length) {
          const chips = node('div', null, 'workout-chips');
          for (const c of ch) chips.append(node('span', c.text, `workout-chip ${c.tone}`));
          box.append(chips);
        }
      }
      const rec = records(now, history, profile.unit);
      if (rec.length) box.append(node('div', `★ New ${rec.join(' · ')}`, 'workout-record'));
      for (const s of suggestions(now, before, profile.unit)) box.append(node('div', `→ ${s}`, 'workout-tip'));
    } else {
      box.append(node('div', 'Name this exercise to compare it with other workouts.', 'hint'));
    }
    out.push(box);
  }
  const actions = node('div', null, 'workout-actions');
  if (!session.finished) {
    actions.append(button('Finish workout', async () => {
      session.finished = true;
      await log.saveSession(session);
      render();
    }));
  }
  out.push(actions);
  out.push(node('p', 'Reps and weights are what was counted and entered. Range (a 2D angle, or a 3D one marked (3D) with '
    + 'BlazePose Lite) and tempo are measured: a change is only shown when it is larger than their error (5°, 0.3 s), range '
    + 'compares well only with the camera in the same place, and a 2D range is never compared with a 3D one. The log stays '
    + 'on this device.', 'hint'));
  return out;
}

// naming an unnamed exercise in the summary: all its sets get the exercise
function nameControl(g) {
  const wrap = node('span', null, 'workout-name');
  const input = node('input');
  Object.assign(input, { placeholder: 'Name it, e.g. Squat', autocomplete: 'off' });
  input.setAttribute('list', 'exerciseNames');
  input.setAttribute('aria-label', 'Exercise name');
  wrap.append(input, button('Save', async () => {
    const name = input.value.trim();
    if (!name) return;
    const same = (await log.exercisesOf(profile.id)).find((e) => e.name.toLowerCase() === name.toLowerCase());
    const last = g.sets[g.sets.length - 1];
    const ex = same ?? await log.addExercise(profile.id, name, last.fp, last.tempo?.dir ?? null, log.pathOf(last));
    if (same) { log.addPrint(same, last.fp, last.tempo?.dir ?? null, log.pathOf(last)); await log.saveExercise(same); }
    for (const s of g.sets) { s.exerciseId = ex.id; await log.saveSet(s); }
    render();
  }));
  return wrap;
}

async function renderHistory() {
  el.title.textContent = 'History';
  const exercises = await log.exercisesOf(profile.id);
  if (!exercises.length) return [node('p', 'No named exercises yet. Name an exercise on the card after a set, or in the workout summary.', 'hint'), backupBox()];
  const out = [];
  for (const ex of exercises) {
    const sets = await log.setsOfExercise(ex.id);
    if (!sets.length) continue;
    const bySession = new Map();
    for (const s of sets) { if (!bySession.has(s.sessionId)) bySession.set(s.sessionId, []); bySession.get(s.sessionId).push(s); }
    const rows = [...bySession.values()].map((g) => summarize(g)).sort((a, b) => b.time - a.time);
    const box = node('section', null, 'workout-exercise');
    box.append(node('h3', ex.name));
    const table = node('table', null, 'analysis-table');
    const head = node('tr');
    for (const h of ['Date', 'Reps per set', 'Weight', 'Volume', 'Range', 'Tempo']) head.append(node('th', h));
    const thead = node('thead');
    thead.append(head);
    table.append(thead);
    const body = node('tbody');
    for (const r of rows.slice(0, 12)) {
      const tr = node('tr'), w = phaseWords(r.dir);
      for (const c of [day(r.time), r.counts.join(', '), r.topKg > 0 ? kgText(r.topKg, profile.unit) : '–',
        r.volumeKg > 0 ? kgText(r.volumeKg, profile.unit) : '–', isNum(r.range) ? `${JOINT[r.joint]} ${Math.round(r.range)}°${r.rangePath === '3d' ? ' (3D)' : ''}` : '–',
        isNum(r.out) ? `${w.out} ${r.out.toFixed(1)} · ${w.back} ${r.back.toFixed(1)} s` : '–']) tr.append(node('td', c));
      body.append(tr);
    }
    table.append(body);
    box.append(table);
    const heaviest = Math.max(0, ...rows.map((r) => r.topKg)), mostReps = Math.max(0, ...rows.flatMap((r) => r.counts));
    const best = Math.max(0, ...rows.map((r) => r.best1rm));
    const rec = [];
    if (heaviest > 0) rec.push(`heaviest ${kgText(heaviest, profile.unit)}`);
    rec.push(`most reps in a set ${mostReps}`);
    if (best > 0) rec.push(`best estimated max ${kgText(best, profile.unit)}`);
    box.append(node('div', `Records: ${rec.join(' · ')} · ${rows.length} ${rows.length === 1 ? 'workout' : 'workouts'}`, 'workout-total'));
    out.push(box);
  }
  out.push(node('p', 'Estimated max: Epley\'s formula from the best set of 1–12 reps, a guide only.', 'hint'));
  out.push(backupBox());
  return out;
}

// ---- backup: the whole log (everyone on this device) to a file, and back ----

function lastBackupText() {
  let t = NaN;
  try { t = Number(localStorage.getItem(BACKUP_KEY)); } catch { /* unknown */ }
  if (!(t > 0)) return 'No backup saved from this device yet.';
  const days = Math.floor((Date.now() - t) / 864e5);
  return `Last backup saved ${days < 1 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}.`;
}

function backupBox() {
  const box = node('section', null, 'workout-exercise workout-backup');
  box.append(node('h3', 'Backup'));
  box.append(node('p', 'Your log is kept on this device only: clearing the browser\'s data deletes it. Save a backup file now and '
    + 'then (keep it in Google Drive, for example), to get the log back or move it to a new phone. Loading a backup adds what '
    + 'is missing; sets already here stay as they are.', 'hint'));
  const row = node('div', null, 'workout-actions');
  row.append(button('⬇ Save a backup', saveBackup, 'workout-backup-save'), button('⬆ Load a backup', chooseBackup, 'workout-restore'));
  box.append(row, node('div', lastBackupText(), 'hint workout-backup-last'));
  return box;
}

async function saveBackup() {
  const data = await log.exportAll();
  const day = new Date().toISOString().slice(0, 10);
  downloadFile(JSON.stringify(data, null, 1), `pose_tracker_backup_${day}.json`, 'application/json');
  try { localStorage.setItem(BACKUP_KEY, String(Date.now())); } catch { /* not remembered */ }
  toast(`Backup saved: ${data.sets.length} sets of ${data.profiles.length} ${data.profiles.length === 1 ? 'person' : 'people'} (see your downloads)`, 'ok', 4000);
  if (tab === 'history') render();
}

function chooseBackup() { el.file?.click(); }

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function restore(file) {
  if (file.size > MAX_BACKUP_MB * 1024 * 1024) { toast(`That file is too large for a backup (over ${MAX_BACKUP_MB} MB)`, 'error', 5000); return; }
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('That file is not a Pose Tracker backup (not readable as one).', 'error', 5000); return; }
  let r;
  try { r = await log.restoreBackup(data); } catch (err) { toast(`The backup could not be loaded: ${err?.message ?? err}`, 'error', 6000); return; }
  if (r.error) { toast(r.error, 'error', 5000); return; }
  const a = r.added, kept = r.found.sets - a.sets;
  const parts = [`${plural(a.sessions, 'workout')} and ${plural(a.sets, 'set')} added`];
  if (a.profiles) parts.push(`${plural(a.profiles, 'person', 'people')}`);
  if (kept > 0) parts.push(`${plural(kept, 'set')} already here`);
  if (r.skipped > 0) parts.push(`${r.skipped} unreadable ${r.skipped === 1 ? 'entry' : 'entries'} left out`);
  toast(`Backup loaded: ${parts.join(' · ')}`, 'ok', 6000);
  window.dispatchEvent(new Event('traininglogchange'));   // who is training may have changed (the set card)
  editing = null;
  render();
}
