// js/constants.js
export const GRAPH = {
  bands: [
    ['Arm–Torso', 'AL', 'AR'],
    ['Elbow', 'EL', 'ER'],
    ['Hip', 'HL', 'HR'],
    ['Knee', 'KL', 'KR'],
    ['Torso', 'TL', 'TR'],
  ],
};

export const LINE_COLS = {
  AL:'#00ffff', AR:'#ff00ff',
  EL:'#00c8ff', ER:'#ff50b4',
  HL:'#00ff99', HR:'#b6ff00',
  KL:'#0096ff', KR:'#ff9600',
  TL:'#96ff96', TR:'#9696ff',
};

export const FULL_NAMES = {
  AL: 'Left Shoulder (Arm-Torso)',
  AR: 'Right Shoulder (Arm-Torso)',
  EL: 'Left Elbow',
  ER: 'Right Elbow',
  HL: 'Left Hip',
  HR: 'Right Hip',
  KL: 'Left Knee',
  KR: 'Right Knee',
  TL: 'Torso Tilt (Left)',
  TR: 'Torso Tilt (Right)'
};

export const CROSS_DEG = 90;
export const HYST_DEG  = 3;
export const PACE_WIN_S = 10;
export const BAR = { pad:10, labelW:110, barW:100, gapLR:12, barH:14 };