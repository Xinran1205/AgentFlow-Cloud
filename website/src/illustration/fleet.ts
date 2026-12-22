import { material } from './field';

// X and Y are the axes of the isometric grid. Each occupied tile is one run.
export function cluster(group: number) {
  const size = [11, 14, 11][group];
  const blocks = Array.from({ length: size ** 2 }, (_, i) => {
    const x = i % size, y = Math.floor(i / size);
    const a = x / (size - 1), b = y / (size - 1);
    const scatter = Math.sin(i * 1.74 + group * 3.76) ** 2;
    const zone = a - b * .4 + .08 * Math.cos(y * .6);
    const phase = zone < [.18, .05, -.09][group] ? 'waiting' : zone > [.73, .65, .36][group] ? 'completed' : 'running';
    const ridge = Math.exp(-((zone - [.37, .28, .24][group]) ** 2 * 18 + (b - .43) ** 2 * 5));
    const h = 12 + Math.round((scatter * .35 + ridge * (1 + scatter * .34)) * [9, 13, 6][group]) * 8;
    const intensity = .17 + scatter * .19 + .62 * ridge;
    return { phase, x: (x - y) * 20, y: (x + y - size + 1) * 10, h, paint: material(phase, intensity) };
  });
  const counts = ['waiting','running','completed'].map(phase => blocks.filter(b => b.phase === phase).length);
  return { size, blocks, counts };
}
