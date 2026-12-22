import { cells, height, radius as r, rise as d, sample, width } from './field';

function draw(ctx: CanvasRenderingContext2D, time: number, focus: string) {
  ctx.clearRect(0, 0, width, height);
  for (const cell of cells) {
    const { x, base } = cell;
    const { y, paint, flash } = sample(cell, time);
    ctx.globalAlpha = focus && cell.phase !== focus ? .16 : 1;

    ctx.fillStyle = paint.left;
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x, y + d);
    ctx.lineTo(x, base + d);
    ctx.lineTo(x - r, base);
    ctx.fill();

    ctx.fillStyle = paint.right;
    ctx.beginPath();
    ctx.moveTo(x, y + d);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x + r, base);
    ctx.lineTo(x, base + d);
    ctx.fill();

    ctx.strokeStyle = paint.edge;
    ctx.lineWidth = .72;
    ctx.beginPath();
    ctx.moveTo(x, y + d);
    ctx.lineTo(x, base + d);
    ctx.stroke();

    ctx.fillStyle = paint.top;
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x, y - d);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + d);
    ctx.fill();
    ctx.strokeStyle = paint.lip;
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x, y - d);
    ctx.lineTo(x + r, y);
    ctx.stroke();

    if (flash > .02 && ctx.globalAlpha === 1) {
      ctx.globalAlpha = .5 * flash;
      ctx.fillStyle = '#eaffff';
      ctx.beginPath();
      ctx.moveTo(x - 13, y);
      ctx.lineTo(x, y - 6.3);
      ctx.lineTo(x + 13, y);
      ctx.lineTo(x, y + 6.3);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
  ctx.globalAlpha = 1;
}

export function animate(canvas: HTMLCanvasElement, toggle: HTMLButtonElement) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const context = canvas.getContext('2d');
  if (!context || !window.IntersectionObserver || !window.ResizeObserver) return;
  const ctx = context;
  let focus = '';
  let visible = false;
  let paused = false;
  let time = 0;
  let previous = 0;
  let frame = 0;
  let slowFrames = 0;

  function loop(now: number) {
    frame = requestAnimationFrame(loop);
    const delta = now - previous;
    if (delta < 30) return;
    // Don't jump over time spent out of view. Stop automatic motion on slow devices.
    slowFrames = previous && delta > 100 ? slowFrames + 1 : 0;
    if (slowFrames > 10) {
      paused = true;
      sync();
      return;
    }
    if (previous) time += Math.min(delta, 64) / 1000;
    previous = now;
    draw(ctx, time, focus);
  }

  function sync() {
    cancelAnimationFrame(frame);
    previous = 0;
    toggle.hidden = reduced.matches;
    toggle.dataset.paused = String(paused);
    toggle.setAttribute('aria-label', (paused ? toggle.dataset.resume : toggle.dataset.pause)!);
    if (visible && !paused && !document.hidden && !reduced.matches) frame = requestAnimationFrame(loop);
  }

  function resize() {
    const ratio = Math.min(2.5, Math.max(1.5, devicePixelRatio));
    const size = Math.min(2100, Math.round(canvas.clientWidth * ratio));
    if (!size) return;
    canvas.width = size;
    canvas.height = Math.round(size * height / width);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    draw(ctx, time, focus);
    canvas.dataset.ready = '';
  }

  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }).observe(canvas);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  toggle.addEventListener('click', () => {
    paused = !paused;
    sync();
  });
  const legend = toggle.parentElement!;
  const states = legend.querySelectorAll<HTMLButtonElement>('[data-phase]');
  for (const state of states) {
    state.disabled = false;
    state.addEventListener('click', () => {
      focus = focus === state.dataset.phase ? '' : state.dataset.phase!;
      for (const button of states) {
        button.setAttribute('aria-pressed', String(button.dataset.phase === focus));
      }
      legend.querySelector('output')!.textContent = focus ? state.dataset.summary! : '';
      draw(ctx, time, focus);
    });
  }
  resize();
  sync();
}
