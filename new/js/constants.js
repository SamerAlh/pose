// js/constants.js
// Clinical names (conventions in angles.js): flexion 0° = straight, elevation 0° = arm along the trunk
export const GRAPH = {
  bands: [
    ['Shoulder elev.', 'AL', 'AR'],
    ['Elbow flexion', 'EL', 'ER'],
    ['Hip flexion', 'HL', 'HR'],
    ['Knee flexion', 'KL', 'KR'],
    ['Trunk tilt', 'TL', 'TR'],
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
  AL: 'Left shoulder elevation',
  AR: 'Right shoulder elevation',
  EL: 'Left elbow flexion',
  ER: 'Right elbow flexion',
  HL: 'Left hip flexion',
  HR: 'Right hip flexion',
  KL: 'Left knee flexion',
  KR: 'Right knee flexion',
  TL: 'Trunk tilt (left side)',
  TR: 'Trunk tilt (right side)'
};

export const BAR ={ pad:10, labelW:110, barW:100, gapLR:12, barH:14 };