import { store } from './store.js';
import { GRAPH, BAR } from './constants.js';

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

// Faded bars: the joint is poorly seen in the selected plane (see updatePlaneScores in angles.js).
function angleAlpha(key) {
  const s = store.planeScores?.[key];
  if (!Number.isFinite(s)) return 1;
  return 0.2 + 0.8 * s;
}

/** Live joint angles in clinical conventions (angles.js), left and right side by side. */
export function drawHud() {
  const { hudCanvas, hctx } = store.els;
  const rowH = 56, xL = BAR.pad + BAR.labelW, xR = xL + BAR.barW + 56, y0 = BAR.pad + 48;
  hctx.fillStyle = '#202020'; hctx.fillRect(0, 0, hudCanvas.width, hudCanvas.height);
  hctx.textAlign = 'left';
  hctx.fillStyle = '#e6e6e6'; hctx.font = '14px Arial,sans-serif';
  hctx.fillText('Joint angles (°)', BAR.pad, BAR.pad + 12);
  // whether the angles are corrected for a turned view (calibration.js)
  const v = store.view;
  if (!store.useModel3D && v?.offset >= 5) {
    hctx.font = '12px Arial,sans-serif';
    hctx.fillStyle = v.corrected ? '#6ee7f3' : '#ffd166';
    hctx.fillText(`${v.corrected ? 'view corrected' : 'view NOT corrected'} (turned ~${5 * Math.round(v.offset / 5)}°)`, BAR.pad + 130, BAR.pad + 12);
  }
  hctx.fillStyle = '#a5d0ff'; hctx.font = '12px Arial,sans-serif';
  hctx.fillText('Left', xL, y0 - 10); hctx.fillText('Right', xR, y0 - 10);

  GRAPH.bands.forEach(([name, kL, kR], i) => {
    const y = y0 + i * rowH;
    hctx.fillStyle = '#e0e0e0'; hctx.font = '13px Arial,sans-serif';
    hctx.fillText(name, BAR.pad, y + BAR.barH - 2);
    for (const [x, key] of [[xL, kL], [xR, kR]]) {
      const val = store.angEma[key];
      hctx.save();
      hctx.globalAlpha = angleAlpha(key);
      hctx.strokeStyle = '#555'; hctx.strokeRect(x, y, BAR.barW, BAR.barH);
      hctx.font = '12px Arial,sans-serif';
      if (Number.isFinite(val)) {
        hctx.fillStyle = '#6ee7f3';
        hctx.fillRect(x + 1, y + 1, Math.round(clamp01(val / 180) * (BAR.barW - 2)), BAR.barH - 2);
        hctx.fillStyle = '#eee'; hctx.fillText(`${val.toFixed(0)}°`, x + BAR.barW + 6, y + BAR.barH - 2);
      } else {
        hctx.fillStyle = '#aaa'; hctx.fillText('--', x + BAR.barW + 6, y + BAR.barH - 2);
      }
      hctx.restore();
    }
  });
}
