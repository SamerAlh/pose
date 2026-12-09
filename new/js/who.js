// js/who.js
// Each person's own calibration, and who is standing in front of the camera.
// A calibration (calibration.js: the width ratio facing the camera and the limb segments' lengths relative to the
// trunk) belongs to a person: it is kept with their profile in the training log and used whenever they are the one
// training (the angles' view correction needs their own proportions).
// The same lengths say, roughly, whose body the camera sees. When several people of this device are calibrated and
// someone stands facing the camera for a moment, their proportions are compared with everyone's: if they clearly fit
// someone other than the person chosen, the app says so once ("This looks like Anna"). It never switches by itself:
// proportions are a weak signal (bench/who-bench.js: right about half the time, unsure otherwise, rarely wrong).

import { store } from './store.js';
import * as log from './trainingLog.js';
import { calibrateStanding, whoIs, proportionGap, proportions, saveCalibration, loadCalibration } from './calibration.js';
import { toast } from './toast.js';

const WHO_FRAMES = 30;   // usable standing frames for one look
const MAX_LOOKS = 3;     // looks per camera session (a look that is not sure may be followed by another)
let frames = [], looks = 0, wanted = false;

/** The calibration of the person training becomes the one in use. Returns true when it changed. */
export async function useProfileCalibration() {
  const me = await log.currentProfile(), people = await log.profiles();
  // (a calibration made before they were kept per person stays in use until someone is calibrated)
  const cal = me.calibration ?? (people.some((p) => p.calibration) ? null : loadCalibration());
  const changed = (cal?.created ?? null) !== (store.calibration?.created ?? null);
  store.calibration = cal;
  return changed;
}

/** A new calibration: kept with the person training. Returns words for the message ("for Anna", and how different
 *  the closest other calibrated person is). */
export async function keepCalibration(cal) {
  const me = await log.currentProfile();
  me.calibration = cal;
  await log.saveProfile(me);
  saveCalibration(cal);
  const others = (await log.profiles()).filter((p) => p.id !== me.id && p.calibration)
    .map((p) => ({ name: p.name, gap: proportionGap(proportions(cal), proportions(p.calibration)) }))
    .filter((o) => Number.isFinite(o.gap)).sort((a, b) => a.gap - b.gap);
  return `for ${me.name}${others.length ? ` · closest other person: ${others[0].name}, ${Math.round(100 * others[0].gap)}% different` : ''}`;
}

/** A camera session starts: look again who is there (only when at least two people are calibrated). */
export async function resetWho() {
  frames = [];
  looks = 0;
  wanted = false;
  try { wanted = (await log.profiles()).filter((p) => p.calibration).length >= 2; } catch { /* no log: no look */ }
}

/** Is a look under way (so the frames need checking)? */
export const lookingWho = () => wanted && looks < MAX_LOOKS;

/** A frame of someone standing straight, facing the camera (as for a calibration). */
export function noteStanding(pose) {
  if (!lookingWho()) return;
  frames.push(pose);
  if (frames.length < WHO_FRAMES) return;
  const poses = frames;
  frames = [];
  looks++;
  look(poses).catch((err) => console.warn('who is training:', err?.message ?? err));
}

async function look(poses) {
  const cal = calibrateStanding(poses);
  if (!cal.ok) return;
  const me = await log.currentProfile(), r = whoIs(cal, await log.profiles());
  if (!r.sure) return;
  looks = MAX_LOOKS;   // sure: no further look in this session
  if (r.best.id !== me.id) {
    toast(`This looks like ${r.best.name}, not ${me.name}. To change who is training: the name at the top of Home, or on the card after a set.`, 'ok', 9000);
  }
}
