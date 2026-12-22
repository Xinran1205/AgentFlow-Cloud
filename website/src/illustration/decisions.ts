// Illustrative local counterfactuals. Each pair of alternatives reuses identical inputs.
export const deadline = 15;
export function reviewSchedule(dependencyFirst: boolean) {
  const model = 6;
  const checkA = 12;
  const checkB = 8;
  const startA = dependencyFirst ? model : 0;
  const startB = dependencyFirst ? 0 : model;
  const runs = [
    { modelStart: startA, model, checkStart: 0, check: checkA, finish: Math.max(startA + model, checkA) },
    { modelStart: startB, model, checkStart: startB + model, check: checkB, finish: startB + model + checkB },
  ];
  return { runs, onTime: runs.filter(run => run.finish <= deadline).length };
}

export function chooseReplica(busy: boolean) {
  // Synthetic estimates in ms, up to the first generated token. Identical model and prompt.
  const replicas = [
    { queue: busy ? 850 : 180, prefill: 80 },
    { queue: 40, prefill: 440 },
    { queue: 320, prefill: 270 },
  ].map(r => ({ ...r, total: r.queue + r.prefill }));
  const selected = replicas.reduce((best, r, i) => r.total < replicas[best].total ? i : best, 0);
  return { replicas, selected };
}

// One minute of synthetic traffic including three bursts, then drain all queues.
// Eight equal slots each finish one call per tick. Reserved slots can be borrowed.
export function replay(reserve: boolean) {
  const queue: {t: number; live: boolean}[] = [];
  const chat: number[] = [], batch: number[] = [], history: number[] = [];
  for (let t = 0; t < 60 || queue.length; t++) {
    const wave = (center: number, height: number, width: number) =>
      Math.max(0, Math.round(height * (1 - Math.abs(t - center) / width)));
    if (t < 60) {
      const incoming = 1 + wave(10, 16, 6) + wave(29, 20, 7) + wave(45, 10, 4);
      const live = 1 + (t % 3 === 0 ? 1 : 0) + wave(15, 4, 6) + wave(33, 5, 6) + wave(49, 3, 5);
      for (let i = 0; i < incoming; i++) queue.push({ t, live: false });
      for (let i = 0; i < live; i++) queue.push({ t, live: true });
    }
    for (let n = 0; n < 8 && queue.length; n++) {
      const first = reserve && n < 3 ? queue.findIndex(req => req.live) : -1;
      const [job] = queue.splice(Math.max(0, first), 1);
      (job.live ? chat : batch).push(t - job.t);
    }
    history.push(queue.filter(req => req.live).length);
  }
  const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
  return { history, chat: p95(chat), batch: p95(batch), processed: chat.length + batch.length };
}
