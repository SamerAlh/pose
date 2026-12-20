// js/trainingLog.js
// The training log, kept on this device only (IndexedDB; in memory when the browser blocks storage, e.g. a private
// window): who is training (profiles), the exercises they named (recognised again later from how they move), the
// workouts (sessions) and every set in them: exercise, reps, weight, tempo and depth. Nothing is sent anywhere.
// Data and rules only; the screens are in workoutUI.js.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const DB_NAME = 'poseTrackerLog', DB_VERSION = 1;
const PROFILE_KEY = 'poseTracker.profile';
export const KG_PER_LB = 0.45359237;
export const STEP = { kg: 2.5, lb: 5 };   // the usual smallest weight change
export const SESSION_GAP = 2 * 3600e3;    // ms: a set this long after the previous one starts a new workout

let opening = null, memory = null;

// ---- storage: IndexedDB, or a Map per store when it cannot be opened ----

function open() {
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('profiles', { keyPath: 'id' });
        d.createObjectStore('exercises', { keyPath: 'id' }).createIndex('profileId', 'profileId');
        d.createObjectStore('sessions', { keyPath: 'id' }).createIndex('profileId', 'profileId');
        const sets = d.createObjectStore('sets', { keyPath: 'id' });
        sets.createIndex('profileId', 'profileId');
        sets.createIndex('exerciseId', 'exerciseId');
        sets.createIndex('sessionId', 'sessionId');
      };
      req.onsuccess = () => {
        const d = req.result;
        // another tab upgrading or deleting the log: let it, and open again on the next use
        d.onversionchange = () => { d.close(); opening = null; };
        resolve(d);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

/** Is the log kept between visits (false: only for this visit, the browser blocks storage)? */
export async function persistent() { return !!(await open()); }

const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
const mem = (name) => { memory ??= {}; return (memory[name] ??= new Map()); };
const copy = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));

async function put(store, obj) {
  const d = await open();
  if (!d) mem(store).set(obj.id, copy(obj));
  else await done(d.transaction(store, 'readwrite').objectStore(store).put(obj));
  return obj;
}

async function get(store, id) {
  const d = await open();
  if (!d) return copy(mem(store).get(id) ?? null);
  return (await done(d.transaction(store).objectStore(store).get(id))) ?? null;
}

async function all(store, index = null, value = undefined) {
  const d = await open();
  if (!d) return [...mem(store).values()].filter((o) => !index || o[index] === value).map(copy);
  const s = d.transaction(store).objectStore(store);
  return done(index ? s.index(index).getAll(value) : s.getAll());
}

async function remove(store, id) {
  const d = await open();
  if (!d) mem(store).delete(id);
  else await done(d.transaction(store, 'readwrite').objectStore(store).delete(id));
}

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* this visit only */ } };

// ---- profiles: who is training ----

/** All profiles, oldest first (a first one, "Me", is made when there is none). */
let firstProfile = null;   // the first profile while it is being made
export async function profiles() {
  let list = await all('profiles');
  if (!list.length) {
    // several parts of the app ask at once when it starts: one "Me" for all of them
    firstProfile ??= put('profiles', { id: newId(), name: 'Me', unit: 'kg', created: Date.now() }).finally(() => { firstProfile = null; });
    await firstProfile;
    list = await all('profiles');
  }
  return list.sort((a, b) => a.created - b.created);
}

/** The profile in use on this device. */
export async function currentProfile() {
  const list = await profiles(), id = lsGet(PROFILE_KEY);
  return list.find((p) => p.id === id) ?? list[0];
}

export function chooseProfile(id) { lsSet(PROFILE_KEY, id); }

export async function addProfile(name, unit = 'kg') {
  const p = await put('profiles', { id: newId(), name: name.trim() || 'Someone', unit, created: Date.now() });
  chooseProfile(p.id);
  return p;
}

export const saveProfile = (p) => put('profiles', p);

// ---- exercises: named once, recognised from how they move ----

const JOINTS = ['A', 'E', 'H', 'K', 'T'];
const PRINTS_KEPT = 8;   // fingerprints kept per exercise (camera placement differs from one workout to the next)

/** The profile's exercises, most recently used first. */
export async function exercisesOf(profileId) {
  return (await all('exercises', 'profileId', profileId)).sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
}

export const getExercise = (id) => get('exercises', id);

/**
 * The angles a set or a fingerprint was counted on: '3d' (BlazePose Lite's 3D angles, marked counter: '3d') or '2d'
 * (the picture's angles; every record from before the mark). Degrees of one never compare with the other's.
 */
export const pathOf = (r) => (r?.counter === '3d' ? '3d' : '2d');
const pathMark = (path) => (path === '3d' ? { counter: '3d' } : {});

export async function addExercise(profileId, name, fp = null, dir = null, path = '2d') {
  const e = { id: newId(), profileId, name: name.trim(), prints: [], dir, created: Date.now(), lastUsed: Date.now() };
  addPrint(e, fp, dir, path);
  return put('exercises', e);
}

export const saveExercise = (e) => put('exercises', e);

/** Learn one more way the exercise looked (its fingerprint, on 2D or 3D angles), keeping the last few. */
export function addPrint(e, fp, dir, path = '2d') {
  if (fp?.D) {
    e.prints = [...(e.prints ?? []), { S: fp.S, F: fp.F, D: fp.D, ...pathMark(path) }].slice(-PRINTS_KEPT);
  }
  if (dir) e.dir = dir;
  e.lastUsed = Date.now();
  return e;
}

/**
 * How alike two movement fingerprints are ({ S, F, D } angles by joint: start, far position, change): the cosine of
 * their joint changes (1 = the same joints in the same proportions and directions) and the ratio of their sizes.
 */
export function likeness(a, b) {
  let dot = 0, na = 0, nb = 0, k = 0;
  for (const j of JOINTS) {
    const x = a?.D?.[j], y = b?.D?.[j];
    if (!isNum(x) || !isNum(y)) continue;
    dot += x * y; na += x * x; nb += y * y; k++;
  }
  if (k < 3 || !(na > 0) || !(nb > 0)) return { cos: 0, ratio: 0 };
  return { cos: dot / Math.sqrt(na * nb), ratio: Math.sqrt(na / nb) };
}

/**
 * The saved exercises most like a movement, best first, with a score 0…1: the best cosine against any of the
 * exercise's fingerprints of a related size, lowered when the movement goes the other way first (up vs down). Only
 * fingerprints on the same angles count (path: '2d' or '3d'); an exercise known only on the other ones is not offered.
 */
export function recognise(exercises, fp, dir = null, path = '2d') {
  const out = [];
  for (const e of exercises) {
    let best = 0;
    for (const p of e.prints ?? []) {
      if (pathOf(p) !== path) continue;
      const { cos, ratio } = likeness(fp, p);
      if (ratio >= 0.6 && ratio <= 1.65) best = Math.max(best, cos);
    }
    if (dir && e.dir && dir !== e.dir) best *= 0.8;
    if (best > 0) out.push({ exercise: e, score: best });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Common names offered when naming an exercise (besides the ones already saved). */
export const COMMON_NAMES = [
  'Squat', 'Lunge', 'Deadlift', 'Romanian deadlift', 'Hip thrust', 'Glute bridge', 'Push-up', 'Bench press',
  'Shoulder press', 'Lateral raise', 'Front raise', 'Biceps curl', 'Triceps extension', 'Row', 'Pull-up',
  'Calf raise', 'Sit-to-stand', 'Knee extension', 'Heel slide', 'Straight leg raise', 'Shoulder flexion',
  'Arm raise', 'Step-up', 'Jumping jacks',
];

// ---- workouts and sets ----

/** The profile's workout under way (not finished, last set less than SESSION_GAP ago), or null. */
export async function openSession(profileId, now = Date.now()) {
  const list = (await all('sessions', 'profileId', profileId)).sort((a, b) => b.start - a.start);
  const last = list[0];
  return last && !last.finished && now - (last.end ?? last.start) < SESSION_GAP ? last : null;
}

/** The workout under way, or a new one. */
export async function sessionFor(profileId, now = Date.now()) {
  return (await openSession(profileId, now)) ?? put('sessions', { id: newId(), profileId, start: now, end: now, finished: false });
}

export const saveSession = (s) => put('sessions', s);
export const getSession = (id) => get('sessions', id);

/** The profile's workouts, newest first. */
export async function sessionsOf(profileId) {
  return (await all('sessions', 'profileId', profileId)).sort((a, b) => b.start - a.start);
}

export async function saveSet(set) {
  set.id ??= newId();
  return put('sets', set);
}

export const deleteSet = (id) => remove('sets', id);

const byTime = (a, b) => a.time - b.time;
export async function setsOfSession(id) { return (await all('sets', 'sessionId', id)).sort(byTime); }
export async function setsOfExercise(id) { return (await all('sets', 'exerciseId', id)).sort(byTime); }
export async function setsOfProfile(id) { return (await all('sets', 'profileId', id)).sort(byTime); }

// ---- weights ----

/** A weight ({ value, unit }) in kg (0 for none). */
export const toKg = (w) => (!w || !isNum(w.value) ? 0 : w.unit === 'lb' ? w.value * KG_PER_LB : w.value);

/** A weight shown in a unit: "40 kg", "88.2 lb", "no weight". */
export function weightText(w, unit = w?.unit ?? 'kg') {
  if (!w || !(w.value > 0)) return 'no weight';
  const v = w.unit === unit ? w.value : unit === 'lb' ? toKg(w) / KG_PER_LB : toKg(w);
  return `${+v.toFixed(1)} ${unit}`;
}

/** The weight one step up or down from w (in w's unit, or the profile's unit when w is none). */
export function stepWeight(w, dir, unit) {
  const u = w?.unit ?? unit, v = Math.max(0, (w?.value ?? 0) + dir * STEP[u]);
  return v > 0 ? { value: +v.toFixed(2), unit: u } : null;
}

// ---- backups: a file on the user's side (a new phone, a cleared browser) ----

const FORMAT = 'pose-tracker-training-log/';

/** Everything on this device, every profile: a backup. (Format 1, read too, held one profile.) */
export async function exportAll() {
  const [profiles, exercises, sessions, sets] = await Promise.all([all('profiles'), all('exercises'), all('sessions'), all('sets')]);
  const current = (await currentProfile()).id;   // who was training here: the one to continue with on another device
  return { format: `${FORMAT}2`, exported: new Date().toISOString(), current, profiles, exercises, sessions, sets };
}

const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 100;
const list = (v) => (Array.isArray(v) ? v : []);
// a record's counter path as a backup gives it: '3d' kept, anything else dropped (2D, as before the mark)
function onPath(r) {
  if (!r || typeof r !== 'object' || !('counter' in r)) return r;
  const { counter, ...rest } = r;
  return { ...rest, ...pathMark(pathOf({ counter })) };
}

/**
 * The records of a backup (a downloaded log: one profile, format 1, or the whole device, format 2), checked: a
 * record without what it needs (its id, its person, its time and count) is left out and counted as skipped.
 */
export function readBackup(data) {
  const format = typeof data?.format === 'string' && data.format.startsWith(FORMAT) ? parseInt(data.format.slice(FORMAT.length), 10) : NaN;
  if (!(format >= 1)) return { error: 'This is not a Pose Tracker backup file.' };
  if (format > 2) return { error: 'This backup was made by a newer version of the app: update the app first.' };
  const people = list(format === 1 ? [data.profile] : data.profiles);
  const profiles = people.filter((p) => p && isId(p.id) && typeof p.name === 'string')
    .map((p) => ({ ...p, name: p.name.trim().slice(0, 80) || 'Someone', unit: p.unit === 'lb' ? 'lb' : 'kg', created: isNum(p.created) ? p.created : Date.now() }));
  if (!profiles.length) return { error: 'This backup holds nobody\'s log.' };
  const ids = new Set(profiles.map((p) => p.id));
  const exercises = list(data.exercises).filter((e) => e && isId(e.id) && ids.has(e.profileId) && typeof e.name === 'string' && e.name.trim())
    .map((e) => ({ ...e, name: e.name.trim().slice(0, 80), prints: list(e.prints).map(onPath) }));
  const sessions = list(data.sessions).filter((s) => s && isId(s.id) && ids.has(s.profileId) && isNum(s.start));
  const sets = list(data.sets).filter((s) => s && isId(s.id) && ids.has(s.profileId) && isId(s.sessionId) && isNum(s.time) && isNum(s.count) && s.count >= 0)
    .map((s) => onPath({ ...s, missed: list(s.missed), cues: list(s.cues) }));
  const given = people.length + list(data.exercises).length + list(data.sessions).length + list(data.sets).length;
  return { profiles, exercises, sessions, sets, skipped: given - profiles.length - exercises.length - sessions.length - sets.length };
}

// add the records that are not on this device yet; one with the same id stays as it is here
async function addMissing(store, records) {
  const d = await open();
  if (!d) {
    const m = mem(store);
    let added = 0;
    for (const r of records) if (!m.has(r.id)) { m.set(r.id, copy(r)); added++; }
    return added;
  }
  return new Promise((resolve, reject) => {
    let added = 0;
    const tx = d.transaction(store, 'readwrite'), s = tx.objectStore(store);
    for (const r of records) {
      const req = s.add(r);
      req.onsuccess = () => { added++; };
      req.onerror = (e) => { e.preventDefault(); e.stopPropagation(); };   // already here: kept as it is
    }
    tx.oncomplete = () => resolve(added);
    tx.onabort = () => reject(tx.error);
  });
}

const hasData = async (profileId) => (await Promise.all(['exercises', 'sessions', 'sets'].map((s) => all(s, 'profileId', profileId)))).some((x) => x.length);

// the backup's person to continue with: the one training when it was saved, else the one who trained last
function backupsCurrent(b, data) {
  if (b.profiles.some((p) => p.id === data.current)) return data.current;
  let last = null;
  for (const s of b.sets) if (!last || s.time > last.time) last = s;
  return last?.profileId ?? b.profiles[0].id;
}

/**
 * Load a backup into the log: what is not on this device yet is added, what is here stays as it is (loading the same
 * file twice adds nothing). An empty profile of the same name as one in the backup (the "Me" a new device starts
 * with) gives way to it. Whoever trains here next: the same person when they have a log here already, else the
 * backup's person of the same name, else the backup's own current person.
 */
export async function restoreBackup(data) {
  const b = readBackup(data);
  if (b.error) return b;
  const before = (await all('profiles')).sort((x, y) => x.created - y.created);
  const hereId = before.some((p) => p.id === lsGet(PROFILE_KEY)) ? lsGet(PROFILE_KEY) : before[0]?.id;
  const added = {};
  for (const store of ['profiles', 'exercises', 'sessions', 'sets']) added[store] = await addMissing(store, b[store]);
  let successor = null;
  for (const p of before) {
    const same = b.profiles.find((x) => x.id !== p.id && x.name.toLowerCase() === String(p.name).trim().toLowerCase());
    if (!same || b.profiles.some((x) => x.id === p.id) || (await hasData(p.id))) continue;
    await remove('profiles', p.id);
    if (p.id === hereId) successor = same.id;
  }
  if (successor) chooseProfile(successor);
  else if (!hereId || !(await hasData(hereId))) chooseProfile(backupsCurrent(b, data));
  return {
    added,
    found: { profiles: b.profiles.length, exercises: b.exercises.length, sessions: b.sessions.length, sets: b.sets.length },
    skipped: b.skipped,
  };
}
