/**
 * Choose the winner when several formats were tried: the smallest file that met
 * the goal. A format that had to paint over transparency only wins when nothing
 * else worked, because losing the clear parts is damage no size saving buys back.
 */
export function pickBest(results) {
  const kept = results.filter((r) => !r.flattened);
  const usable = kept.length ? kept : results;
  const met = usable.filter((r) => r.targetMet !== false);
  return (met.length ? met : usable).reduce((a, b) => (a.size <= b.size ? a : b));
}

/** Formats Auto compares. Only formats that can keep every pixel suit lossless. */
export function autoFormats(opts) {
  const lossless = opts.mode !== 'size' && opts.target === 'lossless';
  return lossless ? ['webp', 'png'] : ['avif', 'webp', 'jpeg'];
}
