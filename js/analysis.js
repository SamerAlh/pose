import { store } from './store.js';
import { toast } from './toast.js';
import { computeSpectrumForKey } from './spectrum.js';
import { FULL_NAMES, LINE_COLS } from './constants.js'; // Import constants

let chart = null;
let loadedData = []; 

export function initAnalysis(){
  const { closeAnalysisBtn, analysisOverlay } = store.els;
  closeAnalysisBtn?.addEventListener('click', () => {
    analysisOverlay.style.display = 'none';
  });
}

export async function loadCsvFile(file) {
  if(!file) return;
  try {
    const text = await file.text();
    const lines = text.trim().split('\n');
    if (lines.length < 2) { toast('Empty CSV', 'error'); return; }
    
    const headers = lines[0].split(',');
    const data = [];
    
    // Simple CSV parser
    for(let i=1; i<lines.length; i++){
      const cols = lines[i].split(',');
      const row = {};
      let hasVal = false;
      headers.forEach((h, idx) => {
        const key = h.trim();
        const val = parseFloat(cols[idx]);
        row[key] = isNaN(val) ? null : val;
        if(row[key] !== null) hasVal = true;
      });
      if(hasVal) data.push(row);
    }
    
    loadedData = data;
    showAnalysisUI();
    renderChart(data);
    toast('CSV imported');
  } catch(e) {
    console.error(e);
    toast('Failed to parse CSV', 'error');
  }
}

function showAnalysisUI() {
  store.els.analysisOverlay.style.display = 'block';
}

function renderChart(data) {
  const ctx = store.els.analysisChart?.getContext('2d');
  if (!ctx) return;
  
  if (chart) { chart.destroy(); }

  const datasets = Object.keys(LINE_COLS).map(key => ({
    label: key,
    data: data.map(r => ({ x: r.t, y: r[key] })),
    borderColor: LINE_COLS[key],
    borderWidth: 1.5,
    pointRadius: 0, 
    pointHoverRadius: 4,
    tension: 0.2 // Slightly smoother lines
  }));

  chart = new Chart(ctx, {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        zoom: {
          pan: { enabled: true, mode: 'x' },
          zoom: { 
            wheel: { enabled: true },
            pinch: { enabled: true },
            mode: 'x'
          }
        },
        legend: { labels: { color: '#ccc' } },
        tooltip: {
             callbacks: {
                 // NEW: Show Full Name in Tooltip
                 title: function(context) {
                    return `Time: ${context[0].parsed.x.toFixed(2)}s`;
                 },
                 label: function(context) {
                     const code = context.dataset.label;
                     const fullName = FULL_NAMES[code] || code;
                     return `${fullName}: ${context.parsed.y.toFixed(1)}°`;
                 }
             }
        }
      },
      scales: {
        x: { 
            type: 'linear', 
            position: 'bottom',
            title: { display: true, text: 'Time (s)', color: '#888' },
            grid: { color: 'rgba(255,255,255,0.1)' },
            ticks: { color: '#ccc' }
        },
        y: {
            title: { display: true, text: 'Angle (°)', color: '#888' },
            grid: { color: 'rgba(255,255,255,0.1)' },
            ticks: { color: '#ccc' },
            min: 0, max: 180
        }
      }
    }
  });

  const update = () => updateStats(chart);
  chart.options.plugins.zoom.zoom.onZoomComplete = update;
  chart.options.plugins.zoom.pan.onPanComplete = update;
  
  updateStats(chart);
}

// NEW: Helper to find average Peaks and Valleys (Mean Max / Mean Min)
function calculateAdvancedStats(data, key) {
  const values = data.map(d => d[key]).filter(v => v !== null && !isNaN(v));
  if (values.length < 5) return null;

  let min = 180, max = 0;
  values.forEach(v => {
    if (v < min) min = v;
    if (v > max) max = v;
  });

  // Simple peak detection for "Mean Max/Min"
  // 1. Smooth slightly
  const smoothed = [];
  for(let i=0; i<values.length; i++){
    const start = Math.max(0, i-1);
    const end = Math.min(values.length-1, i+1);
    let sum=0, c=0;
    for(let j=start; j<=end; j++){ sum+=values[j]; c++; }
    smoothed.push(sum/c);
  }

  // 2. Find local extrema
  const peaks = [];
  const valleys = [];
  
  for(let i=1; i<smoothed.length-1; i++) {
    const prev = smoothed[i-1];
    const curr = smoothed[i];
    const next = smoothed[i+1];

    if(curr > prev && curr > next) {
      peaks.push(values[i]); // Use original value
    } else if (curr < prev && curr < next) {
      valleys.push(values[i]); // Use original value
    }
  }

  const meanMax = peaks.length ? (peaks.reduce((a,b)=>a+b,0)/peaks.length) : max;
  const meanMin = valleys.length ? (valleys.reduce((a,b)=>a+b,0)/valleys.length) : min;

  return { min, max, meanMin, meanMax };
}

function updateStats(chartInstance) {
  const { min, max } = chartInstance.scales.x;
  
  // Filter data to visible range
  const visibleData = loadedData.filter(d => d.t >= min && d.t <= max);
  
  if (visibleData.length < 5) {
    store.els.analysisStats.textContent = 'Zoom out to see stats';
    store.els.analysisRhythm.textContent = '--';
    return;
  }

  // 1. Calculate Stats (Min, Max, Mean Min, Mean Max)
  let statsHtml = '';
  const keys = ['KL','KR','EL','ER', 'AL', 'AR']; 
  
  keys.forEach(k => {
    const s = calculateAdvancedStats(visibleData, k);
    if (s) {
      const name = FULL_NAMES[k] || k;
      statsHtml += `${name}:\n  Abs: ${s.min.toFixed(0)}° - ${s.max.toFixed(0)}°\n  Avg: ${s.meanMin.toFixed(0)}° - ${s.meanMax.toFixed(0)}°\n\n`;
    }
  });
  store.els.analysisStats.textContent = statsHtml || 'No valid data in range';

  // 2. Rhythm (FFT) on visible range
  let rhythmHtml = '';
  
  keys.forEach(k => {
    // Now computeSpectrumForKey works reliably on visibleData
    const s = computeSpectrumForKey(visibleData, k);
    
    // We use a looser check here for analysis mode
    if (s && s.period && s.period > 0.2 && s.period < 10) {
      const rpm = (60 / s.period).toFixed(1);
      const name = FULL_NAMES[k] || k;
      rhythmHtml += `${name}:\n  ${s.period.toFixed(2)}s / cyc\n  ${rpm} RPM\n\n`;
    }
  });
  store.els.analysisRhythm.textContent = rhythmHtml || 'No consistent rhythm detected in this zoom range.';
}