/**
 * Is this file an animation? The canvas only ever hands us the first frame, so
 * the visitor has to be told before they replace a moving image with a still.
 */
export function isAnimated(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  const tag = (at, len = 4) => String.fromCharCode(...b.subarray(at, at + len));
  if (tag(0, 3) === 'GIF') return gifFrames(b) > 1;
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') return tag(12) === 'VP8X' && (b[20] & 0x02) !== 0;
  if (tag(1, 3) === 'PNG') return pngHasFrames(b, tag);
  if (tag(4) === 'ftyp') return tag(8) === 'avis';
  return false;
}

/** Count image blocks, stopping at two. */
function gifFrames(b) {
  const tableSize = (flags) => (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
  let p = 13 + tableSize(b[10]);
  let frames = 0;
  const skipSubBlocks = () => { while (p < b.length && b[p]) p += b[p] + 1; p++; };
  while (p < b.length && frames < 2) {
    if (b[p] === 0x21) { p += 2; skipSubBlocks(); } // extension
    else if (b[p] === 0x2c) { frames++; p += 10 + tableSize(b[p + 9]) + 1; skipSubBlocks(); } // image
    else break; // trailer, or damaged
  }
  return frames;
}

/** APNG declares itself with an acTL chunk ahead of the first IDAT. */
function pngHasFrames(b, tag) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let p = 8; p + 8 <= b.length; p += 12 + view.getUint32(p)) {
    const type = tag(p + 4);
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false;
  }
  return false;
}
