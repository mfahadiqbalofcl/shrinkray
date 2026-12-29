/** The browser app's logic, run in Node with the browser parts faked. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { fitToSize } from '../app/src/engine/compress.js';
import { pickBest, autoFormats } from '../app/src/engine/pick.js';
import { isAnimated } from '../app/src/engine/animated.js';
import { ExpectedError, explainFailure } from '../app/src/engine/errors.js';
import { outputName, savedText, warningsFor } from '../app/src/ui/text.js';

// A stand-in encoder: bytes grow with quality and with the picture's area.
const fakeSize = (targetBytes, perQuality) => fitToSize({
  targetBytes,
  range: [1, 100],
  pixelsAt: async (scale) => ({ scale }),
  encodeAt: async (pixels, quality) => ({ byteLength: Math.round(quality * perQuality * pixels.scale ** 2) }),
});

test('app size mode: finds a low quality instead of giving up early', async () => {
  const r = await fakeSize(300, 100); // only q1 to q3 fit
  assert.equal(r.fits, true);
  assert.equal(r.scale, 1, 'must not shrink a picture that fits at full size');
  assert.equal(r.quality, 3);
});

test('app size mode: fills the budget', async () => {
  const r = await fakeSize(8000, 100);
  assert.ok(r.size <= 8000 && r.size >= 8000 * 0.92, `got ${r.size}`);
});

test('app size mode: shrinks only when the lowest quality is too big, and says when it still misses', async () => {
  const shrunk = await fakeSize(80, 100);
  assert.equal(shrunk.fits, true);
  assert.equal(shrunk.scale, 0.85);
  const missed = await fakeSize(10, 100);
  assert.equal(missed.fits, false);
  assert.equal(missed.scale, 0.61);
});

test('app auto: never trades transparency for a smaller file', () => {
  const jpeg = { format: 'jpeg', size: 10, targetMet: true, flattened: true };
  const webp = { format: 'webp', size: 90, targetMet: false, flattened: false };
  const avif = { format: 'avif', size: 95, targetMet: true, flattened: false };
  assert.equal(pickBest([jpeg, webp, avif]).format, 'avif');
  assert.equal(pickBest([jpeg]).format, 'jpeg');
  assert.ok(!autoFormats({ mode: 'quality', target: 'lossless' }).includes('jpeg'));
});

test('app: tells an animation from a still picture', async () => {
  const frame = (c) => sharp({ create: { width: 20, height: 20, channels: 3, background: c } }).png().toBuffer();
  const frames = [await frame('red'), await frame('blue')];
  for (const format of ['gif', 'webp']) {
    assert.equal(isAnimated(await sharp(frames, { join: { animated: true } }).toFormat(format).toBuffer()), true, `${format} animation`);
    assert.equal(isAnimated(await sharp(frames[0]).toFormat(format).toBuffer()), false, `${format} still`);
  }
  assert.equal(isAnimated(frames[0]), false);
  assert.equal(isAnimated(new Uint8Array(3)), false);
});

test('app: file names and figures', () => {
  assert.equal(outputName('My photo.final.jpg', 'webp', '', 1), 'My photo.final.webp');
  assert.equal(outputName('cat.png', 'avif', 'pic-{n}-{name}', 3), 'pic-3-cat.avif');
  assert.equal(outputName('$&.png', 'webp', '{name}', 1), '$&.webp');
  assert.equal(outputName('cat.png', 'webp', 'a/b:{n}?', 1), 'a-b-1-.webp');
  assert.deepEqual(savedText(0.61), { figure: '39%', word: 'smaller' });
  assert.deepEqual(savedText(5.34), { figure: '+434%', word: 'larger' });
});

test('app: a missed goal is described as the goal that was missed', () => {
  assert.match(warningsFor({ missed: 'size', format: 'webp' }).join(), /under your size/);
  assert.doesNotMatch(warningsFor({ missed: 'fidelity', format: 'avif' }).join(), /Try AVIF/);
  assert.deepEqual(warningsFor({ missed: null, format: 'webp' }), []);
});

test('app: codec failures read as plain words', () => {
  assert.match(explainFailure(new TypeError('Failed to fetch dynamically imported module: x'), 'AVIF'), /Could not load the AVIF encoder/);
  assert.equal(explainFailure(new ExpectedError('as is'), 'AVIF'), 'as is');
});

test('app pool: a worker that broke is replaced, and waiting jobs can be dropped', async () => {
  const made = [];
  globalThis.Worker = class {
    constructor() { made.push(this); this.sent = []; }
    postMessage(m) { this.sent.push(m); }
    terminate() { this.dead = true; }
  };
  const { Pool } = await import('../app/src/engine/pool.js');
  const pool = new Pool(1);
  const input = () => new ArrayBuffer(1);

  const first = pool.run(input(), '', {});
  made[0].onmessage({ data: { id: made[0].sent[0].id, ok: false, error: 'broken', fatal: true } });
  await assert.rejects(first, /broken/);
  assert.equal(made[0].dead, true);

  const second = pool.run(input(), '', {});
  const third = pool.run(input(), '', {});
  assert.equal(made.length, 2, 'the next job gets a fresh worker');
  pool.cancelQueued();
  await assert.rejects(third, /Cancelled/);
  made[1].onmessage({ data: { id: made[1].sent[0].id, ok: true, result: 'fine' } });
  assert.equal(await second, 'fine');
});
