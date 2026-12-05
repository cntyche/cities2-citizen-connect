// Window percentiles cannot reconstruct a pooled distribution. These are explicit
// frame-weighted estimates over window percentiles, with raw legacy samples as fallback.
export function runtimeQuantiles(samples, field) {
  const weighted = (items, p) => {
    const sorted = items.filter(v => Number.isFinite(v.value) && v.weight > 0).sort((a, b) => a.value - b.value);
    const total = sorted.reduce((n, v) => n + v.weight, 0), target = Math.floor((total - 1) * p);
    let count = 0;
    for (const item of sorted) { count += item.weight; if (count > target) return item.value; }
    return null;
  };
  const windowed = field === 'readMs' || field === 'frameMs';
  const values = suffix => samples.flatMap(s => {
    if (windowed && Number.isFinite(s[`${field}${suffix}`]) && s.frames > 0) return [{ value: s[`${field}${suffix}`], weight: s.frames }];
    if (field === 'readMs' && !Object.hasOwn(s, 'frames')) return (s.readSamplesMs || [s.readMs]).map(value => ({ value, weight: 1 }));
    if (!windowed) return [{ value: s[field], weight: 1 }];
    return [];
  });
  const median = values('P50');
  if (!median.some(v => Number.isFinite(v.value) && v.weight > 0)) return null;
  const maxima = values('Max').map(v => v.value).filter(Number.isFinite);
  const means = values('Mean').filter(v => Number.isFinite(v.value) && v.weight > 0);
  return { p50: weighted(median, .5), p95: weighted(values('P95'), .95), p99: weighted(values('P99'), .99),
    max: maxima.length ? maxima.reduce((max, value) => Math.max(max, value), -Infinity) : null,
    mean: means.length ? means.reduce((n, v) => n + v.value * v.weight, 0) / means.reduce((n, v) => n + v.weight, 0) : null,
    ...(windowed ? { method: 'frame-weighted-window-quantiles (estimate)' } : {}) };
}

export function summarizeRuntime(samples) {
  const total = key => samples.reduce((sum, s) => sum + (Number.isFinite(s[key]) ? s[key] : 0), 0);
  const seconds = total('windowSeconds'), frames = total('frames'), domains = {};
  const hasFrames = samples.some(s => Number.isFinite(s.frames));
  for (const s of samples) for (const [name, value] of Object.entries(s.domains || {})) {
    const domain = domains[name] ||= { slices: 0, entities: 0, ms: 0 };
    for (const key of ['slices', 'entities', 'ms']) domain[key] += Number(value[key]) || 0;
  }
  for (const value of Object.values(domains)) value.entitiesPerSecond = seconds > 0 ? value.entities / seconds : null;
  return { windows: samples.length, frames: hasFrames ? frames : null, seconds: hasFrames ? seconds : null, frameMs: runtimeQuantiles(samples, 'frameMs'), readMs: runtimeQuantiles(samples, 'readMs'),
    simFramesPerSecond: seconds > 0 ? total('simulationFrames') / seconds : null,
    dropped: samples.every(s => Number.isFinite(s.dropped)) ? total('dropped') : null,
    legacyDroppedLifetimeMax: samples.reduce((max, s) => !Object.hasOwn(s, 'dropped') && Number.isFinite(s.droppedCount) ? Math.max(max ?? 0, s.droppedCount) : max, null),
    rejected: samples.every(s => Number.isFinite(s.rejected)) ? total('rejected') : null, domains,
    frameCoverage: frames > 0 && seconds > 0 && samples.every(s => Number.isFinite(s.frameMsMean)) ? samples.reduce((n, s) => n + s.frameMsMean * s.frames, 0) / 1000 / seconds : null };
}
