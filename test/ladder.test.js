// Pure tests for the output ladder: parsing, rung naming, the manifest shape.
// No browser — everything here is string/array arithmetic, and it is where the
// "which rungs did we actually ask for" mistakes live.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSizes,
  parseFormats,
  rungDirName,
  rungs,
  hasDeviceRung,
  buildManifest,
  DEFAULT_SIZES,
  DEFAULT_FORMATS,
  DEVICE_RUNG,
} from '../src/output/ladder.js';

test('parseSizes sorts and de-duplicates', () => {
  assert.deepEqual(parseSizes('512,100,256,100'), [100, 256, 512]);
  assert.deepEqual(parseSizes([256, 100]), [100, 256]);
});

test('parseSizes falls back to the default ladder when nothing is given', () => {
  assert.deepEqual(parseSizes(undefined), [...DEFAULT_SIZES]);
  // A bare `--sizes` with no value parses as the boolean `true`; treating that
  // as "no value" rather than as a size keeps a typo from rendering one rung
  // named NaN.
  assert.deepEqual(parseSizes(true), [...DEFAULT_SIZES]);
});

test('parseSizes rejects a non-integer, an out-of-range size, and an empty list', () => {
  assert.throws(() => parseSizes('100.5'), /size must be an integer/);
  assert.throws(() => parseSizes('4'), /size must be an integer/);
  assert.throws(() => parseSizes('4096'), /size must be an integer/);
  assert.throws(() => parseSizes(',,'), /no sizes given/);
});

test('parseFormats normalizes order so a manifest never depends on flag order', () => {
  assert.deepEqual(parseFormats('webp,png'), ['png', 'webp']);
  assert.deepEqual(parseFormats('PNG, JPEG'), ['png', 'jpeg']);
  assert.deepEqual(parseFormats(undefined), [...DEFAULT_FORMATS]);
});

test('parseFormats rejects an unknown format by name', () => {
  assert.throws(() => parseFormats('png,avif'), /unknown format "avif"/);
});

test('rungDirName matches the icon pack directory convention', () => {
  // These exact names already exist in ffreis-opendeck-config/icons — a build
  // that spelled JPEG's directory "-jpeg" would create a second convention for
  // the same thing rather than dropping into the one that is there.
  assert.equal(rungDirName(100, 'png'), '100x100-png');
  assert.equal(rungDirName(85, 'jpeg'), '85x85-jpg');
  assert.equal(rungDirName(512, 'webp'), '512x512-webp');
});

test('rungs expands sizes x formats, sizes outer', () => {
  // Sizes outer matters: the renderer caches one browser context per SIZE, so
  // this order touches each context once instead of thrashing between them.
  assert.deepEqual(
    rungs([100, 256], ['png', 'webp']).map((r) => r.dir),
    ['100x100-png', '100x100-webp', '256x256-png', '256x256-webp'],
  );
});

test('hasDeviceRung sees the one rung ffreis-deck can decode', () => {
  assert.equal(hasDeviceRung(rungs([100], ['png'])), true);
  // 100px WebP is NOT the device rung: the deck decodes PNG only, so a ladder
  // that swapped the format would look right in a directory listing and break
  // the physical deck.
  assert.equal(hasDeviceRung(rungs([100], ['webp'])), false);
  assert.equal(hasDeviceRung(rungs([256, 512], ['png'])), false);
  assert.equal(DEVICE_RUNG.format, 'png');
});

test('buildManifest carries no clock, so regeneration is not a spurious diff', () => {
  const args = {
    preset: 'deck',
    designPx: 256,
    quality: 92,
    keys: [{ id: 'a', label: 'A', accent: 'cyan' }],
    rungs: rungs([100], ['png']),
  };
  const first = JSON.stringify(buildManifest(args));
  const second = JSON.stringify(buildManifest(args));
  assert.equal(first, second);
  assert.doesNotMatch(first, /\d{4}-\d{2}-\d{2}/, 'manifest must not embed a date');
});

test('buildManifest names the device rung and every rung it wrote', () => {
  const manifest = buildManifest({
    preset: 'deck',
    designPx: 256,
    quality: 92,
    keys: [{ id: 'a', accent: 'cyan' }],
    rungs: rungs([100, 512], ['png', 'webp']),
  });
  assert.equal(manifest.deviceRung, '100x100-png');
  assert.deepEqual(
    manifest.rungs.map((r) => r.dir),
    ['100x100-png', '100x100-webp', '512x512-png', '512x512-webp'],
  );
  assert.deepEqual(manifest.rungs.map((r) => r.lossy), [false, true, false, true]);
  // A key with no label still appears, with an empty one — the manifest is the
  // list of what exists, not of what happened to be labelled.
  assert.deepEqual(manifest.keys, [{ id: 'a', label: '', accent: 'cyan' }]);
});
