/** Small pure helpers for the words and file names the page shows. */

/** Output file name. The pattern takes {n} and {name}; characters a file system refuses become dashes. */
export function outputName(original, ext, pattern, n) {
  const base = original.replace(/\.[^.]+$/, '');
  const p = pattern.trim();
  const stem = p ? p.replace(/\{n\}/g, () => String(n)).replace(/\{name\}/g, () => base) : base;
  return `${stem.replace(/[\\/:*?"<>|]/g, '-')}.${ext}`;
}

/** The "39%" figure and the word under it, for a result of any size. */
export function savedText(ratio) {
  const pct = Math.round((1 - ratio) * 100);
  return pct < 0 ? { figure: `+${-pct}%`, word: 'larger' } : { figure: `${pct}%`, word: 'smaller' };
}

/** Everything about a result the visitor should know before using it. */
export function warningsFor(res) {
  const out = [];
  if (res.grewLargerThanSource) out.push('Larger than your original; it was already well optimised, so keep the original.');
  if (res.animated) out.push('This was an animation. Only its first frame is kept.');
  if (res.flattened) out.push('JPEG has no transparency, so the clear parts are now white.');
  if (res.missed === 'size') {
    out.push('Could not get under your size, even after shrinking the picture. This is the smallest it goes.' +
      (res.format === 'png' ? ' PNG keeps every pixel, so try WebP or AVIF.' : ''));
  }
  if (res.missed === 'lossless') out.push('JPEG always changes some pixels. Pick PNG, WebP or AVIF for lossless.');
  if (res.missed === 'fidelity') {
    out.push(res.format === 'avif' ? 'Could not fully reach that fidelity. This is the closest it gets.' : 'This format could not reach that fidelity. Try AVIF.');
  }
  return out;
}
