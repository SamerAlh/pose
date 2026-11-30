// js/tempoView.js
// "Tempo and key positions" in the analysis view: for each set, the key positions of a rep (where the movement stops
// or turns, from the timing engine's js/timing/phases.js) drawn as skeletons on one common scale with their main
// angles, the path of a rep through them, the typical duration of every phase, how steady each phase is from rep to
// rep and whether it slowed or sped up over the set, the reps against the target tempo (js/tempo.js), and a table
// with every rep's phases.

import { poseFromRow } from './csv.js';
import { isNum, median, quantile } from './timing/dsp.js';
import { movementDirection, phaseWords, asTempo, tempoFault, tempoCue, loadTarget, targetText } from './tempo.js';

const KEYS = ['AL', 'AR', 'EL', 'ER', 'HL', 'HR', 'KL', 'KR', 'TL', 'TR'];
const JOINTS = [['A', 'shoulder'], ['E', 'elbow'], ['H', 'hip'], ['K', 'knee'], ['T', 'trunk']];
const BONES = [
  ['left_shoulder', 'right_shoulder'], ['left_shoulder', 'left_elbow'], ['left_elbow', 'left_wrist'],
  ['right_shoulder', 'right_elbow'], ['right_elbow', 'right_wrist'], ['left_hip', 'right_hip'],
  ['left_shoulder', 'left_hip'], ['right_shoulder', 'right_hip'], ['left_hip', 'left_knee'], ['left_knee', 'left_ankle'],
  ['right_hip', 'right_knee'], ['right_knee', 'right_ankle'],
];

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function table(headers, rows) {
  const tb = el('table', null, 'analysis-table');
  const hr = el('tr');
  headers.forEach((h) => hr.appendChild(el('th', h)));
  tb.appendChild(el('thead')).appendChild(hr);
  const body = tb.appendChild(el('tbody'));
  for (const r of rows) {
    const tr = el('tr');
    r.forEach((c) => tr.appendChild(typeof c === 'object' && c ? el('td', c.text, c.cls) : el('td', c)));
    body.appendChild(tr);
  }
  return tb;
}

const s1 = (v) => (isNum(v) ? v.toFixed(1) : '–');

// the recorded row nearest to time t
function rowAt(rows, t) {
  let lo = 0, hi = rows.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (rows[mid].t < t) lo = mid; else hi = mid; }
  return Math.abs(rows[lo].t - t) <= Math.abs(rows[hi].t - t) ? rows[lo] : rows[hi];
}

// The visit of a key position that best shows it: the one whose angles are nearest the key position's own.
function bestVisit(rows, key) {
  let best = null, bd = Infinity;
  for (const t of key.at) {
    const r = rowAt(rows, t);
    let s = 0, k = 0;
    KEYS.forEach((name, c) => { if (isNum(key.pose[c]) && isNum(r[name])) { s += (r[name] - key.pose[c]) ** 2; k++; } });
    const d = k ? s / k : Infinity;
    if (d < bd) { bd = d; best = r; }
  }
  return best;
}

// Names of the key positions in order from the start: Top / Bottom (or Start / Far end), Middle in between.
function keyNames(keys, words) {
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const mids = keys.length - 2;
  return keys.map((k, i) => (i === 0 ? cap(words.start) : i === keys.length - 1 ? cap(words.far) : mids > 1 ? `Middle ${i}` : 'Middle'));
}

// The angles that tell the key positions apart (moving 10° or more between them), as "knee 95°, hip 80°".
function keyAngles(keys) {
  const moving = JOINTS.filter(([j]) => {
    const v = keys.map((k) => (k.pose[KEYS.indexOf(`${j}L`)] + k.pose[KEYS.indexOf(`${j}R`)]) / 2).filter(isNum);
    return v.length > 1 && Math.max(...v) - Math.min(...v) >= 10;
  });
  return keys.map((k) => moving.map(([j, name]) => {
    const l = k.pose[KEYS.indexOf(`${j}L`)], r = k.pose[KEYS.indexOf(`${j}R`)];
    const v = isNum(l) && isNum(r) ? (l + r) / 2 : isNum(l) ? l : r;
    return `${name} ${Math.round(v)}°`;
  }).join(', '));
}

// Skeletons of the key positions, all on one scale (so a lower position is drawn lower).
function drawKeyPoses(poses, names, angles) {
  const wrap = el('div', null, 'key-poses');
  const pts = poses.flatMap((p) => p?.keypoints.filter((k) => k.score >= 0.3) ?? []);
  if (!pts.length) return null;
  const minX = Math.min(...pts.map((k) => k.x)), maxX = Math.max(...pts.map((k) => k.x));
  const minY = Math.min(...pts.map((k) => k.y)), maxY = Math.max(...pts.map((k) => k.y));
  const W = 132, H = 160, pad = 12, dpr = Math.min(2, window.devicePixelRatio || 1);
  const s = Math.min((W - 2 * pad) / Math.max(1, maxX - minX), (H - 2 * pad) / Math.max(1, maxY - minY));
  const ox = (W - s * (maxX - minX)) / 2 - s * minX, oy = (H - s * (maxY - minY)) / 2 - s * minY;
  poses.forEach((pose, i) => {
    const card = el('figure', null, 'key-pose');
    const cv = el('canvas');
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = `${W}px`; cv.style.height = `${H}px`;
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, W, H);
    if (pose) {
      const M = new Map(pose.keypoints.filter((k) => k.score >= 0.3).map((k) => [k.name, k]));
      ctx.strokeStyle = '#66d9ff';
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      for (const [a, b] of BONES) {
        const A = M.get(a), B = M.get(b);
        if (!A || !B) continue;
        ctx.beginPath(); ctx.moveTo(ox + s * A.x, oy + s * A.y); ctx.lineTo(ox + s * B.x, oy + s * B.y); ctx.stroke();
      }
      ctx.fillStyle = '#ffd166';
      for (const k of M.values()) { ctx.beginPath(); ctx.arc(ox + s * k.x, oy + s * k.y, 2.5, 0, 2 * Math.PI); ctx.fill(); }
    }
    card.appendChild(cv);
    const cap = el('figcaption');
    cap.appendChild(el('strong', names[i]));
    if (angles[i]) cap.appendChild(el('span', angles[i]));
    card.appendChild(cap);
    wrap.appendChild(card);
  });
  return wrap;
}

/** Fill the box with the tempo and key positions of every set of the timing result. */
export function renderTempoBox(box, result, rows) {
  box.replaceChildren();
  const sets = (result.sets || []).filter((s) => s.keys?.reps?.length);
  if (!sets.length) {
    box.appendChild(el('div', 'No complete rep to time (a rep goes from a still or turning position and back).'));
    return;
  }
  const target = loadTarget();
  sets.forEach((s, si) => {
    const kp = s.keys;
    if (sets.length > 1) box.appendChild(el('h4', `Set ${si + 1} (${s1(s.start)}–${s1(s.end)} s)`));
    // which way the movement goes: from the body parts that move most between the start and the far position
    const visits = kp.keys.map((k) => bestVisit(rows, k)), poses = visits.map((r) => (r ? poseFromRow(r) : null));
    const dir = movementDirection(poses[0], poses[kp.far]), words = phaseWords(dir);
    const names = keyNames(kp.keys, words), angles = keyAngles(kp.keys);
    const pics = drawKeyPoses(poses, names, angles);
    if (pics) box.appendChild(pics);
    else box.appendChild(el('div', `Key positions: ${names.map((n, i) => `${n} (${angles[i] || '–'})`).join(', ')}`));

    const typical = kp.reps.filter((r) => r.typical), path = kp.path ?? [];
    box.appendChild(el('div', `Path of a rep: ${path.map((k) => names[k]).join(' → ')}`
      + ` (${kp.keys.length} key positions; ${typical.length} of ${kp.reps.length} reps on this path).`));
    // the phases of the typical path, named: "down", "hold at Bottom", "up to Middle"…
    const label = (ph) => {
      if (ph.kind === 'hold') return `hold at ${names[ph.at]}`;
      const w = kp.keys[ph.to].frac > kp.keys[ph.from].frac ? words.out : words.back;
      return kp.keys.length > 2 ? `${w} to ${names[ph.to]}` : w;
    };
    const stats = s.keys.stats ?? [];
    const pause = median(typical.map((r) => r.pause).filter(isNum));
    if (stats.length) {
      const parts = stats.map((st) => `${label(st)} ${s1(st.median)} s`);
      if (isNum(pause)) parts.push(`pause at ${names[0]} ${s1(pause)} s`);
      box.appendChild(el('div', `Typical rep (median of ${typical.length}): ${parts.join(' · ')}`, 'tempo-typical'));
      // steadiness: the middle half of the reps
      const spread = stats.filter((st) => st.durations.length >= 4 && (st.kind === 'move' || st.median >= 0.2))
        .map((st) => `${label(st)} ${s1(st.q1)}–${s1(st.q3)} s`);
      if (spread.length) box.appendChild(el('div', `Rep to rep (middle half of the reps): ${spread.join(', ')}`));
      // a phase that changed over the set (a clear trend, not one odd rep)
      for (const st of stats) {
        if (!isNum(st.slope) || st.kind !== 'move') continue;
        const change = st.last - st.first;
        if (Math.abs(change) < Math.max(0.25, 0.15 * st.median) || !(Math.abs(st.slope) > 2.5 * st.se)) continue;
        const up = change > 0;
        box.appendChild(el('div', `The ${label(st)} phase ${up ? 'slowed' : 'sped up'} over the set: about ${s1(st.first)} s in the first reps, `
          + `${s1(st.last)} s in the last${up && label(st) === words.back && dir === 'down' ? ' (slowing on the way up is a common sign of fatigue)' : ''}.`,
        up ? 'analysis-note warn' : 'analysis-note'));
      }
    }
    // against the target tempo
    let faults = null;
    if (target) {
      faults = kp.reps.map((r, i) => (r.typical || isNum(r.out)
        ? tempoFault(asTempo({ out: r.out, hold: r.hold, back: r.back, pauseBefore: i > 0 ? kp.reps[i - 1].pause : NaN }, dir), target) : null));
      const timed = kp.reps.filter((r) => isNum(r.out)).length, off = faults.filter(Boolean);
      const by = new Map();
      faults.forEach((f, i) => { if (f) { const c = tempoCue(f, dir); by.set(c, [...(by.get(c) ?? []), i + 1]); } });
      box.appendChild(el('div', `Target tempo ${targetText(target)}: ${timed - off.length} of ${timed} reps on target`
        + (off.length ? `; ${[...by].map(([c, list]) => `${c.toLowerCase()} (rep ${list.join(', ')})`).join('; ')}` : ''),
      off.length ? 'analysis-note warn' : 'analysis-note'));
    }
    // every rep
    const head = ['Rep', 'Start (s)', ...(stats.length ? stats.map((st) => `${label(st)} (s)`) : ['Phases (s)']), `Pause (s)`, 'Note'];
    const rowsOut = kp.reps.map((r, i) => {
      const cells = [String(i + 1), s1(r.start)];
      if (stats.length && r.typical) cells.push(...r.phases.map((ph) => s1(ph.dur)));
      else if (stats.length) {
        cells.push({ text: r.phases.map((ph) => `${ph.kind === 'hold' ? 'hold' : names[ph.to]} ${s1(ph.dur)}`).join(' · '), cls: 'dim' });
        for (let k = 1; k < stats.length; k++) cells.push('');
      } else cells.push(r.phases.map((ph) => s1(ph.dur)).join(' · '));
      cells.push(s1(r.pause));
      const note = !r.typical ? (r.gap ? 'data gap' : `other path: ${r.path.map((k) => names[k]).join(' → ')}`)
        : faults?.[i] ? `⏱ ${tempoCue(faults[i], dir)}` : '';
      cells.push(note ? { text: note, cls: 'quality warn' } : '');
      return cells;
    });
    box.appendChild(table(head, rowsOut));
  });
  box.appendChild(el('div', 'Key positions are where the movement stops or turns, found from the reps themselves. '
    + 'A phase starts and ends where the speed is 10% of that movement\'s peak (smooth, slow moves are fitted with a smooth '
    + 'movement where keypoint noise hides that point). Up and down come from the body parts that move most. On test '
    + 'recordings phases are timed to about ±0.1–0.2 s (slow, small movements ±0.3 s); a turn that is fast on one side and '
    + 'slow on the other can be placed up to ~0.06 s towards its slow side.', 'analysis-note'));
}
