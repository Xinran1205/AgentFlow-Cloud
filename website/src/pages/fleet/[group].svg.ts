import { cluster } from '../../illustration/fleet';

export function getStaticPaths() {
  return [0, 1, 2].map(group => ({params: {group: String(group)}}));
}

export function GET({ params }: {params: {group: string}}) {
  const { size, blocks } = cluster(Number(params.group));
  const pad = (w: number) => `M-${w} 0L0 -${w/2} ${w} 0 0 ${w/2}Z`;
  const tiles = blocks.map(({x,y,h,paint:p}) => `<g transform="translate(${x} ${y-h})">
    <path fill="${p.left}" d="M-18.5 0L0 9.25v${h}l-18.5 -9.25Z"/>
    <path fill="${p.right}" d="M18.5 0L0 9.25v${h}l18.5 -9.25Z"/>
    <path fill="${p.top}" d="${pad(18.5)}"/>
    <path stroke="${p.lip}" fill="none" d="M-18.5 0L0 -9.25 18.5 0"/>
    </g>`).join('');
  const w = size*20;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-320 -255 640 445">
    <path fill="#22193f" stroke="#44377d" d="${pad(w+14)}" transform="translate(0 10)"/>
    <path fill="#121124" stroke="#918aff" d="${pad(w+14)}"/>
    <path fill="none" stroke="#a29cff" opacity=".38" stroke-dasharray="6 7" d="${pad(w+34)}"/>
    ${tiles}</svg>`;
  return new Response(svg, {headers:{'Content-Type':'image/svg+xml'}});
}
