// The CSS legend and both renderers describe the same sample batch.
// Projection coordinates use one unit system, independent of display density.
const columns = 21;
const rows = 16;
const dx = 10;
const dy = 4.86;
const horizon = 88;
export const width = (columns + rows) * dx * 2;
export const height = horizon + (columns + rows) * dy * 2;
export const radius = 18.55;
export const rise = radius * dy / dx;

type RGB = [number, number, number];
type Phase = 'waiting' | 'running' | 'completed';
function mix(a: RGB, b: RGB, amount: number): RGB {
  const t = Math.max(0, Math.min(1, amount));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function color(rgb: RGB, scale = 1) {
  return '#' + rgb.map(c => Math.round(c * scale).toString(16).padStart(2, '0')).join('');
}
export function material(phase: Phase, intensity: number) {
  let surface: RGB;
  let shadow: RGB;
  if (phase === 'waiting') {
    surface = mix([129, 57, 218], [197, 139, 255], intensity);
    shadow = [42, 8, 99];
  } else if (phase === 'completed') {
    surface = mix([1, 196, 130], [97, 255, 200], intensity);
    shadow = [0, 68, 60];
  } else {
    surface = intensity < .52
      ? mix([3, 87, 237], [6, 179, 255], intensity / .52)
      : mix([6, 179, 255], [105, 245, 255], (intensity - .52) / .48);
    shadow = [2, 21, 75];
  }
  return {
    top: color(surface),
    lip: color(mix(surface, [255, 255, 255], .34)),
    left: color(mix(shadow, surface, .31), .8),
    right: color(mix(shadow, surface, .61), .95),
    edge: color(mix(shadow, surface, .76)),
  };
}

function palette(phase: Phase) {
  return Array.from({ length: 64 }, (_, i) => material(phase, i / 63));
}
const colors = { waiting: palette('waiting'), running: palette('running'), completed: palette('completed') };

// Keep draw order from the far corner to the viewer for occlusion.
export const cells = Array.from({ length: columns * rows }, (_, i) => {
  const u = i % columns;
  const v = Math.floor(i / columns);
  const boundary = u + (rows - 1 - v) * .44;
  const phase: Phase = boundary < 6.1 ? 'waiting' : boundary >= 20.8 ? 'completed' : 'running';
  const noise = Math.sin(i * 78.233 + 11.1) * 43758.5453;
  return {
    u, v, phase, seed: noise - Math.floor(noise),
    x: (rows + u - v) * dx * 2,
    base: horizon + (u + v + 1) * dy * 2,
  };
});

export function sample(cell: typeof cells[number], time: number) {
  const { u, v, phase, seed, base } = cell;
  let elevation: number;
  let light: number;
  const swell = Math.sin(.57 * u + .45 * v - time * 1.35);
  if (phase === 'running') {
    // Two traveling ridges, one along the back edge, one across the center.
    const ridge = u - 12.4 + .21 * v - 2.05 * Math.sin(.31 * v - time * .78 + .35);
    const crest = Math.exp(-.061 * ridge ** 2 - .021 * (v - 6.6 + 2 * Math.sin(.64 * time)) ** 2);
    const back = Math.exp(-.057 * (u - 2.1 - 1.8 * Math.sin(.65 * time)) ** 2 - .11 * v ** 2);
    const wake = .5 + .5 * Math.cos(u * .68 - v * .48 - 1.6 * time);
    const wave = .87 * crest + .23 * back + .13 * wake + .065 * swell;
    elevation = 29 + wave * 104 + 5 * seed;
    light = .185 + wave * .83 + seed * .1;
  } else {
    elevation = 14 + 2.4 * swell + 2 * seed;
    light = .42 + .16 * swell + .3 * seed;
  }
  const flash = phase === 'running' && seed > .88
    ? Math.max(0, Math.sin(seed * 80 - time * 1.6)) ** 4 : 0;
  const index = Math.min(63, Math.max(0, Math.round((light + flash * .24) * 63)));
  return { y: base - elevation, paint: colors[phase][index], flash };
}
