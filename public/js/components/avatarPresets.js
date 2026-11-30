// Ready-made profile pictures: small pixel-art characters on a transparent
// background, drawn on a canvas and saved as PNG through the normal avatar
// upload (the server only accepts real raster images).
// Each sprite is a 12×12 grid; '.' is transparent, letters map to colours.

const SPRITES = [
  {
    id: 'cat', label: 'Cat', colors: { o: '#f59e0b', d: '#18181b', p: '#f472b6' },
    rows: [
      '.o........o.',
      '.oo......oo.',
      '.oooooooooo.',
      'oooooooooooo',
      'ooddooooddoo',
      'ooddooooddoo',
      'oooooppooooo',
      'oooodoodoooo',
      '.oooooooooo.',
      '..oooooooo..',
    ],
  },
  {
    id: 'robot', label: 'Robot', colors: { g: '#a1a1aa', c: '#22d3ee', d: '#3f3f46', r: '#ef4444' },
    rows: [
      '.....r......',
      '.....g......',
      '..gggggggg..',
      '..gccggccg..',
      '..gccggccg..',
      '..gggggggg..',
      '..ggddddgg..',
      '..gggggggg..',
      '.gggggggggg.',
      '.g.gggggg.g.',
      '...gg..gg...',
    ],
  },
  {
    id: 'ghost', label: 'Ghost', colors: { v: '#c4b5fd', d: '#1e1b4b' },
    rows: [
      '....vvvv....',
      '..vvvvvvvv..',
      '.vvvvvvvvvv.',
      '.vvddvvddvv.',
      '.vvddvvddvv.',
      '.vvvvvvvvvv.',
      '.vvvvvvvvvv.',
      '.vvvvvvvvvv.',
      '.vvvvvvvvvv.',
      '.vv.vvvv.vv.',
      '.v...vv...v.',
    ],
  },
  {
    id: 'frog', label: 'Frog', colors: { g: '#22c55e', w: '#f4f4f5', d: '#14532d' },
    rows: [
      '..ww....ww..',
      '.wddw..wddw.',
      '.wddw..wddw.',
      '.gwwggggwwg.',
      'gggggggggggg',
      'gggggggggggg',
      'gdggggggggdg',
      'ggddddddddgg',
      '.gggggggggg.',
      '..gggggggg..',
    ],
  },
  {
    id: 'bear', label: 'Bear', colors: { b: '#a16207', l: '#fde68a', d: '#1c1917' },
    rows: [
      '.bb......bb.',
      'bllb....bllb',
      'bbbbbbbbbbbb',
      '.bbbbbbbbbb.',
      '.bbdbbbbdbb.',
      '.bbbbbbbbbb.',
      '.bbbllllbbb.',
      '.bbllddllbb.',
      '..bbllllbb..',
      '...bbbbbb...',
    ],
  },
  {
    id: 'fox', label: 'Fox', colors: { o: '#f97316', w: '#fafafa', d: '#1c1917' },
    rows: [
      'o..........o',
      'oo........oo',
      'ooo......ooo',
      'oooooooooooo',
      'ooddooooddoo',
      'oooooooooooo',
      'wwwoooooowww',
      '.wwwwddwwww.',
      '..wwwwwwww..',
      '....wwww....',
    ],
  },
  {
    id: 'owl', label: 'Owl', colors: { b: '#78716c', y: '#facc15', d: '#1c1917', o: '#f97316' },
    rows: [
      '.b........b.',
      '.bb......bb.',
      '.bbbbbbbbbb.',
      'bbyyybbyyybb',
      'bbydybbydybb',
      'bbyyybbyyybb',
      'bbbbboobbbbb',
      '.bbbbbbbbbb.',
      '.bbbbbbbbbb.',
      '...oo..oo...',
    ],
  },
  {
    id: 'slime', label: 'Slime', colors: { s: '#2dd4bf', w: '#f0fdfa', d: '#134e4a' },
    rows: [
      '.....ss.....',
      '....ssss....',
      '...sswsss...',
      '..sssssssss.',
      '.ssdssssdss.',
      '.ssdssssdss.',
      'ssssssssssss',
      'sssssddsssss',
      'ssssssssssss',
      '.ssssssssss.',
    ],
  },
  {
    id: 'mushroom', label: 'Mushroom', colors: { r: '#ef4444', w: '#fafafa', l: '#fde68a', d: '#1c1917' },
    rows: [
      '....rrrr....',
      '..rrrrrrrr..',
      '.rrwwrrrwwr.',
      'rrrwwrrrwwrr',
      'rrrrrwwrrrrr',
      'rrrrrrrrrrrr',
      '..llllllll..',
      '..lldlldll..',
      '..llllllll..',
      '...llllll...',
    ],
  },
  {
    id: 'cactus', label: 'Cactus', colors: { g: '#16a34a', p: '#f472b6', t: '#c2410c' },
    rows: [
      '.....pp.....',
      '.....gg.....',
      '....gggg....',
      '.g..gggg....',
      '.gg.gggg..g.',
      '..gggggg.gg.',
      '....gggggg..',
      '....gggg....',
      '..tttttttt..',
      '..tttttttt..',
      '...tttttt...',
    ],
  },
  {
    id: 'heart', label: 'Heart', colors: { r: '#f43f5e', w: '#ffe4e6' },
    rows: [
      '.rrr....rrr.',
      'rrwrr..rrrrr',
      'rwrrrrrrrrrr',
      'rrrrrrrrrrrr',
      '.rrrrrrrrrr.',
      '..rrrrrrrr..',
      '...rrrrrr...',
      '....rrrr....',
      '.....rr.....',
    ],
  },
  {
    id: 'smiley', label: 'Smiley', colors: { y: '#facc15', d: '#1c1917' },
    rows: [
      '....yyyy....',
      '..yyyyyyyy..',
      '.yyyyyyyyyy.',
      '.yyddyyddyy.',
      'yyyddyyddyyy',
      'yyyyyyyyyyyy',
      '.ydyyyyyydy.',
      '.yyddddddyy.',
      '..yyyyyyyy..',
      '....yyyy....',
    ],
  },
];

// Paints one sprite, centred with a one-cell transparent margin, as hard-edged squares.
function paint(ctx, size, sprite) {
  const rows = sprite.rows;
  const h = rows.length;
  const w = Math.max(...rows.map((r) => r.length));
  const cell = Math.floor(size / (Math.max(w, h) + 2));
  const ox = Math.floor((size - w * cell) / 2);
  const oy = Math.floor((size - h * cell) / 2);
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = false;
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = sprite.colors[row[x]];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
    }
  });
}

export const PRESETS = SPRITES.map((sprite) => ({
  id: sprite.id,
  label: sprite.label,
  draw: (ctx, size) => paint(ctx, size, sprite),
}));

// Paints a preset onto a new transparent canvas.
export async function renderPreset(preset, _name, size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  preset.draw(canvas.getContext('2d'), size);
  return canvas;
}

export async function presetBlob(preset, name, size = 512) {
  const canvas = await renderPreset(preset, name, size);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image.'))), 'image/png'));
}

// Used by tests and tooling: every sprite row must be 12 cells wide.
export function spriteProblems() {
  const out = [];
  for (const s of SPRITES) {
    s.rows.forEach((r, i) => { if (r.length !== 12) out.push(`${s.id} row ${i} is ${r.length} wide`); });
    for (const ch of s.rows.join('')) if (ch !== '.' && !s.colors[ch]) out.push(`${s.id} uses undefined colour “${ch}”`);
  }
  return out;
}
