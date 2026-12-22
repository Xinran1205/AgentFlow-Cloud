import { cells, height, radius as r, rise as d, sample, width } from '../illustration/field';

// Separate, cacheable first frame. A slow script or a blocked canvas still shows the wave.
export function GET() {
  const blocks = cells.map(cell => {
    const { x, base } = cell;
    const { y, paint } = sample(cell, 0);
    const h = (base - y).toFixed(1);
    return `<g transform="translate(${x} ${y.toFixed(1)})">
      <path fill="${paint.left}" d="M-${r} 0L0 ${d}v${h}l-${r} -${d}Z"/>
      <path fill="${paint.right}" d="M${r} 0L0 ${d}v${h}l${r} -${d}Z"/>
      <path fill="${paint.top}" d="M-${r} 0L0 -${d} ${r} 0 0 ${d}Z"/>
      <path fill="none" stroke="${paint.lip}" stroke-width=".7" d="M-${r} 0L0 -${d} ${r} 0"/>
    </g>`;
  }).join('');
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${blocks}</svg>`,
    { headers: { 'Content-Type': 'image/svg+xml' } });
}
