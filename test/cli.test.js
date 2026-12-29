import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/shrinkray.js', import.meta.url));

test('cli: never writes over an input file or over another result', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'shrinkray-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const picture = sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 200, g: 90, b: 40 } } });
  const jpg = await picture.clone().jpeg().toBuffer();
  await writeFile(join(dir, 'a.jpg'), jpg);
  await writeFile(join(dir, 'a.png'), await picture.clone().png().toBuffer());

  await run(process.execPath, [CLI, join(dir, 'a.jpg'), '--format', 'jpeg']);
  assert.deepEqual(await readFile(join(dir, 'a.jpg')), jpg, 'the original must survive');

  await run(process.execPath, [CLI, join(dir, 'a.jpg'), join(dir, 'a.png'), '--format', 'webp']);
  assert.deepEqual((await readdir(dir)).sort(), ['a-2.webp', 'a-compressed.jpg', 'a.jpg', 'a.png', 'a.webp']);
});
