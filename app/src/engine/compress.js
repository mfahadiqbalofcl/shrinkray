/**
 * The compression engine, browser edition. Same idea as the Node tool: don't
 * guess a quality number, binary-search it against the perceptual metric to find
 * the smallest file that stays under a visible-difference ceiling (quality mode)
 * or that fills a KB budget (size mode). Encoding is monotonic in quality, so a
 * seeded search converges in ~3-4 encodes.
 */

import { FORMATS, encode } from './codecs.js';
import { decode, decodeScaled, resizeImageData, flatten, hasAlpha } from './image.js';
import { referenceFromImageData, compareToReference } from './metric.js';
import { isAnimated } from './animated.js';
import { ExpectedError } from './errors.js';
import { autoFormats, pickBest } from './pick.js';
import { QUALITY_TARGETS, visualScore } from '../../../core/dssim.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const SEED = {
  'visually-lossless': { avif: 88, webp: 92, jpeg: 92 },
  high: { avif: 72, webp: 85, jpeg: 85 },
  balanced: { avif: 55, webp: 78, jpeg: 78 },
  small: { avif: 40, webp: 62, jpeg: 62 },
  tiny: { avif: 28, webp: 45, jpeg: 45 },
};

async function bisect(probe, satisfies, prefer, [lo, hi], seed, { maxIters = 3, goodEnough, climbCapAt } = {}) {
  let best = null;
  const seen = new Map();
  const at = async (q) => {
    q = clamp(Math.round(q), lo, hi);
    if (seen.has(q)) return seen.get(q);
    const c = await probe(q);
    seen.set(q, c);
    return c;
  };
  let next = clamp(seed, lo, hi);
  for (let i = 0; i < maxIters && lo <= hi; i++) {
    const c = await at(next);
    const ok = satisfies(c);
    if (ok && (!best || prefer(c, best))) best = c;
    if (ok && goodEnough?.(c)) break;
    if (!ok && c.dir === 'down' && climbCapAt && c.quality >= climbCapAt) break;
    if (c.dir === 'down' ? ok : !ok) hi = c.quality - 1;
    else lo = c.quality + 1;
    next = Math.floor((lo + hi) / 2);
  }
  return { best, evaluated: [...seen.values()] };
}

/**
 * Compress one already-decoded source.
 * @param {ImageData} source  the working pixels (already resized/flattened as needed)
 * @param {object} opts { format, mode, target, targetKB, effort }
 * @param {object} ctx  { originalSize, width, height, note }
 */
// AVIF is the one slow WASM codec, so search it FAST and re-encode the winner
// at a better setting once. Other formats encode quickly, so search == final.
// WebP `method` trades encode time for file size at essentially constant DSSIM,
// so we SEARCH quality with the cheap fast setting (correct perceptual guidance,
// a fraction of the time) and re-encode the winner once at the slower setting for
// the smaller final file. JPEG has no such knob.
//
// AVIF is the exception: its `speed` knob is wildly nonlinear in a single-threaded
// WASM build — measured here, speed 10 ~0.5s, speed 7 ~5.6s, speed 4 ~90s, for a
// tiny size gain. Anything below speed ~9 makes a browser tab unusable, so AVIF
// runs at max speed (effort 0) for both search and final. codecs.js also clamps a
// hard floor so a manual effort slider can't freeze the tab.
const FINAL_EFFORT = { avif: 0, webp: 4, jpeg: 1, png: 0 };
const SEARCH_EFFORT = { avif: 0, webp: 0, jpeg: 1, png: 0 };


// Size mode: full size first, then the same steps down as the Node tool.
const SCALES = [1, 0.85, 0.72, 0.61];
const SIZE_PROBES = 8; // enough to bisect 1..100 completely

/**
 * Find the best quality that fits `targetBytes`, shrinking the picture only when
 * even the lowest quality is too big.
 * @param {(scale:number)=>Promise<object>} pixelsAt      source pixels at a scale
 * @param {(pixels:object, quality:number)=>Promise<ArrayBuffer>} encodeAt
 * @param {[number,number]} range  quality bounds
 */
export async function fitToSize({ targetBytes, range, pixelsAt, encodeAt }) {
  let smallest = null;
  for (const scale of SCALES) {
    const pixels = await pixelsAt(scale);
    const probe = async (quality) => {
      const buffer = await encodeAt(pixels, quality);
      return { quality, buffer, size: buffer.byteLength, dir: 'up', pixels, scale };
    };
    const { best, evaluated } = await bisect(
      probe,
      (c) => c.size <= targetBytes,
      (a, b) => a.size > b.size,
      range,
      // Once the full size has failed, check that the lowest quality fits before searching.
      scale === 1 ? 55 : range[0],
      { maxIters: SIZE_PROBES, goodEnough: (c) => c.size >= targetBytes * 0.92 }
    );
    if (best) return { ...best, fits: true };
    const least = evaluated.reduce((a, b) => (a.size <= b.size ? a : b));
    if (!smallest || least.size < smallest.size) smallest = least;
  }
  return { ...smallest, fits: false };
}

async function run(source, fmt, opts, ctx) {
  const longest = Math.max(source.width, source.height);
  if (longest > fmt.maxSide) {
    throw new ExpectedError(`${fmt.label} can't hold a picture longer than ${fmt.maxSide} px, and this one is ${longest} px. Pick AVIF or JPEG, or set Resize.`);
  }
  const reference = await referenceFromImageData(source);
  const finalEffort = opts.effort ?? FINAL_EFFORT[fmt.id] ?? 4;
  const searchEffort = opts.effort != null ? opts.effort : (SEARCH_EFFORT[fmt.id] ?? finalEffort);
  const mime = fmt.mime;

  const finalize = (buffer, d, note, missed = null, pixels = source) => {
    const size = buffer.byteLength;
    return {
      bytes: buffer, format: fmt.id, label: fmt.label, ext: fmt.ext, mime,
      size, dssim: d, score: visualScore(d),
      width: pixels.width, height: pixels.height,
      originalSize: ctx.originalSize, ratio: size / ctx.originalSize,
      savedBytes: ctx.originalSize - size,
      grewLargerThanSource: size >= ctx.originalSize,
      targetMet: !missed, missed, // which goal was missed: 'size' | 'lossless' | 'fidelity'
      animated: ctx.animated, flattened: ctx.flattened, note,
    };
  };

  if (opts.mode === 'size') {
    // Size mode must measure at the effort we ship, so it fills the budget.
    const targetBytes = Math.round(opts.targetKB * 1024);
    const winner = await fitToSize({
      targetBytes,
      range: fmt.quality,
      pixelsAt: (scale) => (scale === 1 ? source : resizeImageData(source, Math.round(longest * scale))),
      encodeAt: (pixels, quality) => encode(pixels, fmt.id, { quality, effort: finalEffort }),
    });
    const { pixels, scale } = winner;
    const d = fmt.lossy ? await compareToReference(scale === 1 ? reference : await referenceFromImageData(pixels), winner.buffer, mime) : 0;
    const note = (fmt.lossy ? `q${winner.quality}` : 'lossless') + (scale === 1 ? '' : ` @${Math.round(scale * 100)}%`);
    return finalize(winner.buffer, d, note, winner.fits ? null : 'size', pixels);
  }

  // PNG only comes lossless here; the others when the target asks for it.
  if (!fmt.lossy || (opts.target === 'lossless' && fmt.canLossless)) {
    const buffer = await encode(source, fmt.id, { quality: 100, effort: finalEffort, lossless: true });
    return finalize(buffer, 0, 'lossless');
  }
  if (opts.target === 'lossless') { // JPEG: the closest it gets, and say so
    const buffer = await encode(source, fmt.id, { quality: 100, effort: finalEffort });
    return finalize(buffer, await compareToReference(reference, buffer, mime), 'q100', 'lossless');
  }

  // Quality mode: search FAST, then re-encode the winner once at the final effort.
  const ceiling = typeof opts.target === 'number' ? opts.target : QUALITY_TARGETS[opts.target ?? 'high'];
  const seed = SEED[opts.target]?.[fmt.id] ?? 70;
  const probe = async (quality) => {
    const buffer = await encode(source, fmt.id, { quality, effort: searchEffort });
    const d = await compareToReference(reference, buffer, mime);
    return { quality, buffer, size: buffer.byteLength, dssim: d, dir: 'down' };
  };
  const { best, evaluated } = await bisect(
    probe,
    (c) => c.dssim <= ceiling,
    (a, b) => a.size < b.size,
    fmt.quality, seed,
    { goodEnough: (c) => c.dssim >= ceiling * 0.75, climbCapAt: 93 }
  );
  const chosen = best ?? evaluated.reduce((a, b) => (a.dssim <= b.dssim ? a : b));

  // Re-encode the winner once at the final effort (smaller file, same quality).
  // Higher effort only shrinks the file and never raises DSSIM, so the guarantee
  // holds; we re-measure to report the honest number.
  if (finalEffort !== searchEffort) {
    const buffer = await encode(source, fmt.id, { quality: chosen.quality, effort: finalEffort });
    const d = await compareToReference(reference, buffer, mime);
    return finalize(buffer, d, `q${chosen.quality}`, d <= ceiling ? null : 'fidelity');
  }
  return finalize(chosen.buffer, chosen.dssim, `q${chosen.quality}`, chosen.dssim <= ceiling ? null : 'fidelity');
}

/**
 * Public: compress raw file bytes with one format.
 * @param {ArrayBuffer|Uint8Array} input
 * @param {string} inputType  MIME of the input (for decode)
 * @param {object} opts { format, mode, target, targetKB, effort, maxEdge, background }
 */
export async function compress(input, inputType, opts) {
  const fmt = FORMATS[opts.format];
  if (!fmt) throw new Error(`Unknown format: ${opts.format}`);
  const originalSize = input.byteLength ?? input.length;

  // Decode (optionally downscale), then flatten alpha for opaque-only formats.
  let source = opts.maxEdge
    ? await decodeScaled(input, inputType, opts.maxEdge)
    : await decode(input, inputType);
  const flattened = !fmt.alpha && hasAlpha(source);
  if (flattened) source = await flatten(source, opts.background);

  return run(source, fmt, opts, { originalSize, flattened, animated: isAnimated(input) });
}

/**
 * Encode ONCE at an explicit quality (no search). Powers the live precision
 * panel, where the user drags a quality slider and sees the result update.
 */
export async function probeOnce(input, inputType, opts) {
  const fmt = FORMATS[opts.format];
  if (!fmt) throw new Error(`Unknown format: ${opts.format}`);
  const originalSize = input.byteLength ?? input.length;
  let source = opts.maxEdge ? await decodeScaled(input, inputType, opts.maxEdge) : await decode(input, inputType);
  const flattened = !fmt.alpha && hasAlpha(source);
  if (flattened) source = await flatten(source, opts.background);
  const reference = await referenceFromImageData(source);
  const quality = fmt.lossy ? clamp(Math.round(opts.quality ?? 75), 1, 100) : 100;
  const effort = opts.effort ?? FINAL_EFFORT[fmt.id] ?? 4;
  const buffer = await encode(source, fmt.id, { quality, effort });
  const d = fmt.lossy ? await compareToReference(reference, buffer, fmt.mime) : 0;
  const size = buffer.byteLength;
  return {
    bytes: buffer, format: fmt.id, label: fmt.label, ext: fmt.ext, mime: fmt.mime,
    size, dssim: d, score: visualScore(d), quality,
    width: source.width, height: source.height, originalSize,
    ratio: size / originalSize, savedBytes: originalSize - size,
    grewLargerThanSource: size >= originalSize, note: fmt.lossy ? `q${quality}` : 'lossless', targetMet: true, missed: null,
    animated: isAnimated(input), flattened,
  };
}

/** Try several formats, return the smallest that met the goal + all candidates. */
export async function compressAuto(input, inputType, opts) {
  const wanted = opts.formats?.length ? opts.formats : autoFormats(opts);
  const originalSize = input.byteLength ?? input.length;

  // Decode once; reuse the pixels across formats.
  let base = opts.maxEdge ? await decodeScaled(input, inputType, opts.maxEdge) : await decode(input, inputType);
  const alpha = hasAlpha(base);
  const animated = isAnimated(input);

  const candidates = [];
  for (const id of wanted) {
    const fmt = FORMATS[id];
    if (!fmt) continue;
    const flattened = !fmt.alpha && alpha;
    const source = flattened ? await flatten(base, opts.background) : base;
    try {
      candidates.push(await run(source, fmt, opts, { originalSize, flattened, animated }));
    } catch (err) {
      candidates.push({ format: id, error: err.message });
    }
  }
  const ok = candidates.filter((c) => !c.error);
  if (!ok.length) throw new ExpectedError(candidates[0]?.error || 'No format could encode this picture.');
  return { best: pickBest(ok), candidates: ok.sort((a, b) => a.size - b.size) };
}
