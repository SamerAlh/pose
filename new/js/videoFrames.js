// js/videoFrames.js
// How many frames a video file holds, and when each is shown, read from the file itself: for MP4 / MOV (what phones
// and most cameras record) the video track's sample tables (stts: each frame's duration, ctts: B-frame reordering,
// elst: the edit list's start), so the frame-by-frame analysis (videoAnalysis.js) can tell what share of the frames
// it analysed, which ones it missed, and whether the frame rate varies. The browser itself gives neither the frame
// count nor the frame rate (requestVideoFrameCallback only gives each presented frame's time). Other containers
// (WebM: MediaRecorder's files) and fragmented MP4 return null: the analysis then estimates from the frames' times.
// Only the 'moov' box is read (a few hundred kB, wherever it lies in the file). No DOM; works on a File, a Blob or
// anything with size and slice(a, b).arrayBuffer(). Also the coverage of an analysis (coverageOf): the frames
// analysed against the frames expected.

export const COVERAGE_OK = 0.98;   // a smaller share of the frames analysed is reported as incomplete
const MAX_MOOV = 64 << 20;   // a moov larger than this is not read (a 40-minute 30 fps video has about 2 MB)
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);

const read = async (blob, a, b) => new DataView(await blob.slice(a, b).arrayBuffer());
const fourcc = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const u64 = (v, o) => v.getUint32(o) * 2 ** 32 + v.getUint32(o + 4);
const i64 = (v, o) => v.getInt32(o) * 2 ** 32 + v.getUint32(o + 4);

// the boxes in v from a to b: [{ type, start (of the payload), end }]
function boxes(v, a, b) {
  const out = [];
  for (let o = a; o + 8 <= b;) {
    let size = v.getUint32(o), head = 8;
    const type = fourcc(v, o + 4);
    if (size === 1) { size = u64(v, o + 8); head = 16; } else if (size === 0) size = b - o;
    if (size < head || o + size > b) break;
    out.push({ type, start: o + head, end: o + size });
    o += size;
  }
  return out;
}

// the top-level moov box of the file, as a DataView over its payload
async function moovOf(blob) {
  for (let o = 0; o + 8 <= blob.size;) {
    const h = await read(blob, o, Math.min(blob.size, o + 16));
    let size = h.getUint32(0), head = 8;
    const type = fourcc(h, 4);
    if (size === 1) { size = u64(h, 8); head = 16; } else if (size === 0) size = blob.size - o;
    if (o === 0 && type !== 'ftyp') return null;   // not an MP4 / MOV
    if (size < head) return null;
    if (type === 'moov') return size - head > MAX_MOOV ? null : read(blob, o + head, o + size);
    o += size;
  }
  return null;
}

// a track's boxes by type (the first of each), walking the containers
function index(v, a, b, into = {}) {
  for (const x of boxes(v, a, b)) {
    into[x.type] ??= x;
    if (CONTAINERS.has(x.type)) index(v, x.start, x.end, into);
  }
  return into;
}

/**
 * The video track's frames: { count, times (s, each frame's presentation time, ascending, as the browser shows them:
 * after the edit list), duration (s, to the end of the last frame), fps (count / duration), variable (true when the
 * frame durations differ by more than 10%), source: 'mp4' } or null (not an MP4 / MOV, fragmented, unreadable).
 */
export async function videoFrameTable(blob) {
  try {
    const v = await moovOf(blob);
    if (!v) return null;
    const top = boxes(v, 0, v.byteLength);
    if (top.some((x) => x.type === 'mvex')) return null;   // fragmented: the samples are in the fragments
    const mvhd = top.find((x) => x.type === 'mvhd');
    const movieScale = mvhd ? v.getUint32(mvhd.start + (v.getUint8(mvhd.start) === 1 ? 20 : 12)) : 0;
    for (const trak of top.filter((x) => x.type === 'trak')) {
      const t = index(v, trak.start, trak.end);
      if (!t.hdlr || fourcc(v, t.hdlr.start + 8) !== 'vide' || !t.mdhd || !t.stts) continue;
      const scale = v.getUint32(t.mdhd.start + (v.getUint8(t.mdhd.start) === 1 ? 20 : 12));
      if (!(scale > 0)) return null;
      // decode times from the frame durations
      const n = v.getUint32(t.stts.start + 4), dts = [], durs = [];
      let d = 0;
      for (let i = 0, o = t.stts.start + 8; i < n; i++, o += 8) {
        const count = v.getUint32(o), delta = v.getUint32(o + 4);
        for (let k = 0; k < count; k++) { dts.push(d); durs.push(delta); d += delta; }
      }
      if (!dts.length) return null;
      // composition offsets (frames shown in another order than decoded)
      const cts = dts.slice();
      if (t.ctts) {
        const signed = v.getUint8(t.ctts.start) === 1, m = v.getUint32(t.ctts.start + 4);
        for (let i = 0, o = t.ctts.start + 8, s = 0; i < m && s < cts.length; i++, o += 8) {
          const count = v.getUint32(o), off = signed ? v.getInt32(o + 4) : v.getUint32(o + 4);
          for (let k = 0; k < count && s < cts.length; k++, s++) cts[s] += off;
        }
      }
      // the edit list: an empty edit delays the track, the first real edit says where in the media it starts
      let start = 0, delay = 0;
      if (t.elst) {
        const ver = v.getUint8(t.elst.start), m = v.getUint32(t.elst.start + 4), step = ver === 1 ? 20 : 12;
        for (let i = 0, o = t.elst.start + 8; i < m; i++, o += step) {
          const dur = ver === 1 ? u64(v, o) : v.getUint32(o), mt = ver === 1 ? i64(v, o + 8) : v.getInt32(o + 4);
          if (mt === -1) { if (movieScale > 0) delay += dur / movieScale; continue; }
          start = mt;
          break;
        }
      }
      const times = cts.map((c) => (c - start) / scale + delay).sort((a, b) => a - b);
      const duration = times[times.length - 1] + durs[durs.length - 1] / scale;
      const sorted = durs.slice().sort((a, b) => a - b), lo = sorted[Math.floor(0.02 * (sorted.length - 1))], hi = sorted[Math.ceil(0.98 * (sorted.length - 1))];
      return {
        count: times.length, times, duration, fps: times.length / Math.max(1e-6, duration - Math.max(0, times[0])),
        variable: hi > 1.1 * lo, source: 'mp4',
      };
    }
    return null;
  } catch {
    return null;
  }
}

// the frame times of the table within [a, b] that no analysed time matches (within a quarter of a frame)
export function missingFrames(table, times, a, b) {
  const ts = [...times].sort((x, y) => x - y), tol = 0.25 / Math.max(1, table.fps), out = [];
  let j = 0;
  for (const ft of table.times) {
    if (ft < a - tol || ft > b + tol) continue;
    while (j < ts.length && ts[j] < ft - tol) j++;
    if (!(j < ts.length && Math.abs(ts[j] - ft) <= tol)) out.push(ft);
  }
  return out;
}

/**
 * The share of the file's frames that were analysed: { analysed, expected, missing, share, complete, method ('mp4':
 * the file's frame table; 'times': estimated from the frames' times), fps, variable, ended ('end', 'range',
 * 'stalled', 'cancelled'), recovered (second pass), outOfOrder, text (one line for the user) }.
 * Without a table: the frames expected are those analysed, plus those that fit (at the median step) before the first
 * one and after the last one (when the video did not play to its end), and in each gap longer than 1.6 times the
 * usual step before it (median of the last 15) that seeking did not find empty (a gap found empty is the file's own).
 */
export function coverageOf(times, { table = null, startT = 0, endT = Infinity, duration = NaN, ended = 'end', own = [], outOfOrder = 0, recovered = 0, unreachable = 0 } = {}) {
  const ts = [...new Set(times)].sort((a, b) => a - b), n = ts.length;
  const steps = ts.slice(1).map((t, i) => t - ts[i]).filter((d) => d > 0);
  const step = steps.length ? median(steps) : NaN;
  let expected, method, fps, variable;
  if (table) {
    const tol = 0.25 / Math.max(1, table.fps), b = ended === 'end' || ended === 'range' ? endT : endT;
    const inRange = table.times.filter((ft) => ft >= startT - tol && ft <= b + tol);
    expected = inRange.length;
    method = 'mp4';
    fps = table.fps;
    variable = table.variable;
    const missing = missingFrames(table, ts, startT, b).length;
    return finish({ analysed: expected - missing, expected, method, fps, variable });
  }
  method = 'times';
  fps = step > 0 ? 1 / step : NaN;
  variable = steps.length >= 10 && (() => { const s = [...steps].sort((a, b) => a - b); return s[Math.ceil(0.9 * (s.length - 1))] > 1.3 * s[Math.floor(0.1 * (s.length - 1))]; })();
  let extra = 0;
  if (n && step > 0) {
    extra += Math.max(0, Math.round((ts[0] - startT) / step));
    const end = Math.min(endT, Number.isFinite(duration) ? duration : Infinity);
    if (ended !== 'end' && Number.isFinite(end)) extra += Math.max(0, Math.round((end - ts[n - 1]) / step) - 1);
    // each gap against the usual step just before it (the median of the last 15, as the analysis judged it while
    // playing): a variable frame rate changes the usual step, and a slower stretch is no gap
    const recent = [];
    for (let i = 1; i < n; i++) {
      const d = ts[i] - ts[i - 1], usual = recent.length >= 3 ? median(recent) : step;
      // (the rows keep times to 0.1 ms: matched within 1 ms)
      if (d > 1.6 * usual && !own.some((g) => Math.abs(g[0] - ts[i - 1]) < 1e-3)) extra += Math.round(d / usual) - 1;
      recent.push(d);
      if (recent.length > 15) recent.shift();
    }
  }
  expected = n + extra;
  return finish({ analysed: n, expected, method, fps, variable });

  function finish(c) {
    const share = c.expected > 0 ? c.analysed / c.expected : 0;
    const complete = (ended === 'end' || ended === 'range') && share >= COVERAGE_OK;
    const how = c.method === 'mp4' ? "frame count from the file's frame table" : 'frames expected estimated from the frames\' times';
    const why = ended === 'stalled' ? 'the video stopped giving frames' : ended === 'cancelled' ? 'stopped before the end' : '';
    const pct = `${Math.floor(1000 * share) / 10}%`;
    const text = `${c.analysed} of ${c.expected} frames analysed (${pct}; ${how}${c.variable ? ', variable frame rate' : ''})`
      + `${recovered ? `, ${recovered} found again in a second pass` : ''}${why ? `: ${why}` : ''}.`;
    return { ...c, missing: c.expected - c.analysed, share, complete, ended, recovered, unreachable, outOfOrder, emptyGaps: own.length, text };
  }
}
