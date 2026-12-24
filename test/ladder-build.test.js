// End-to-end ladder tests: a real compile() through headless Chromium, asserting
// that every rung is written, at its own true pixel size, in its own real format.
//
// Why assert the DIMENSIONS of each rung and not just that files appeared: the
// whole reason the ladder exists is that a consumer was upscaling a 100px raster.
// A ladder that wrote three copies of the same 100px image under bigger directory
// names would look identical in a listing and fix nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile } from '../src/compiler.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** True when the error is Playwright failing because the browser isn't usable. */
function isBrowserMissing(err) {
  const msg = String(err && err.message);
  return /Executable doesn't exist|playwright install|browserType\.launch|Host system is missing dependencies|no usable sandbox/i.test(
    msg,
  );
}

/** Width/height straight out of a PNG's IHDR — stdlib only, no image dependency. */
function pngSize(buffer) {
  assert.ok(buffer.subarray(0, 8).equals(PNG_MAGIC), 'not a PNG (bad magic header)');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * Width/height out of a WebP, whichever of the three containers it is.
 *
 * "RIFF"…"WEBP" then a FourCC saying which: `VP8 ` (simple lossy — what an
 * opaque canvas encodes to), `VP8L` (lossless), or `VP8X` (extended, used when
 * there is an alpha or animation chunk). Reading all three rather than pinning
 * one keeps this asserting the DIMENSIONS, which is the point, instead of
 * accidentally asserting which container Chromium happened to pick.
 */
function webpSize(buffer) {
  assert.equal(buffer.subarray(0, 4).toString('latin1'), 'RIFF', 'not a RIFF container');
  assert.equal(buffer.subarray(8, 12).toString('latin1'), 'WEBP', 'RIFF but not WebP');
  const fourCC = buffer.subarray(12, 16).toString('latin1');
  if (fourCC === 'VP8 ') {
    // 10-byte frame header; the last 4 bytes are 14-bit width then height.
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (fourCC === 'VP8X') {
    // Canvas size: two 24-bit little-endian values, each stored minus one.
    const read24 = (off) => buffer.readUIntLE(off, 3) + 1;
    return { width: read24(24), height: read24(27) };
  }
  if (fourCC === 'VP8L') {
    // 14-bit width-1 then 14-bit height-1, packed after the 1-byte signature.
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  throw new assert.AssertionError({ message: `unknown WebP chunk "${fourCC}"` });
}

/** Write a minimal 1-key preset (ai glyph) into a fresh temp dir. */
function writeFixturePreset({ label = 'FIX', output } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'icon-compiler-ladder-'));
  const outputYaml = output ? `output:\n${output}` : '';
  writeFileSync(
    join(dir, 'theme.yaml'),
    `size: 64\n${outputYaml}palette:\n  cyan: { hex: "#22d3ee", rgb: "34,211,238" }\n`,
  );
  writeFileSync(
    join(dir, 'keys.yaml'),
    `keys:\n  - { id: fixture, label: ${JSON.stringify(label)}, accent: cyan, glyph: { source: ai, name: blip } }\n`,
  );
  mkdirSync(join(dir, 'glyphs', 'ai'), { recursive: true });
  writeFileSync(
    join(dir, 'glyphs', 'ai', 'blip.svg'),
    '<svg viewBox="0 0 64 64" fill="currentColor"><circle cx="32" cy="32" r="20"/></svg>\n',
  );
  return dir;
}

test('compile() writes every rung at its own true pixel size, in its own format', async (t) => {
  const presetDir = writeFixturePreset();
  const outDir = join(presetDir, 'out');
  try {
    let result;
    try {
      result = await compile({ presetDir, sizes: '64,128', formats: 'png,webp', outDir });
    } catch (err) {
      if (isBrowserMissing(err)) {
        t.skip(`Chromium not launchable in this environment: ${err.message}`);
        return;
      }
      throw err;
    }

    assert.equal(result.written.length, 4, 'one file per rung');
    assert.deepEqual(
      result.rungs.map((r) => r.dir),
      ['64x64-png', '64x64-webp', '128x128-png', '128x128-webp'],
    );

    assert.deepEqual(pngSize(readFileSync(join(outDir, '64x64-png', 'fixture.png'))), {
      width: 64,
      height: 64,
    });
    assert.deepEqual(pngSize(readFileSync(join(outDir, '128x128-png', 'fixture.png'))), {
      width: 128,
      height: 128,
    });
    assert.deepEqual(webpSize(readFileSync(join(outDir, '64x64-webp', 'fixture.webp'))), {
      width: 64,
      height: 64,
    });
    assert.deepEqual(webpSize(readFileSync(join(outDir, '128x128-webp', 'fixture.webp'))), {
      width: 128,
      height: 128,
    });
  } finally {
    rmSync(presetDir, { recursive: true, force: true });
  }
});

test('compile() writes a manifest naming the rungs and the keys', async (t) => {
  const presetDir = writeFixturePreset();
  const outDir = join(presetDir, 'out');
  try {
    let result;
    try {
      result = await compile({ presetDir, sizes: '64', formats: 'png', outDir });
    } catch (err) {
      if (isBrowserMissing(err)) {
        t.skip(`Chromium not launchable in this environment: ${err.message}`);
        return;
      }
      throw err;
    }
    const manifest = JSON.parse(readFileSync(result.manifestPath, 'utf8'));
    assert.deepEqual(
      manifest.rungs.map((r) => r.dir),
      ['64x64-png'],
    );
    assert.deepEqual(manifest.keys, [{ id: 'fixture', label: 'FIX', accent: 'cyan' }]);
    // The ladder here has no 100x100 PNG, which the deck would need — reported
    // as a warning rather than an error, because a non-deck preset is allowed.
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /100x100 PNG rung/);
  } finally {
    rmSync(presetDir, { recursive: true, force: true });
  }
});

test('compile() with `size` keeps the legacy flat layout and writes no manifest', async (t) => {
  // Every existing caller is written against `--size N --out <dir>` producing
  // `<dir>/<id>.png`. Moving those files into a rung subdirectory would break
  // them silently — the build would still succeed, and the consumer would find
  // nothing where it looked.
  const presetDir = writeFixturePreset();
  const outDir = join(presetDir, 'out');
  try {
    let result;
    try {
      result = await compile({ presetDir, size: 64, outDir });
    } catch (err) {
      if (isBrowserMissing(err)) {
        t.skip(`Chromium not launchable in this environment: ${err.message}`);
        return;
      }
      throw err;
    }
    assert.deepEqual(result.written, [join(outDir, 'fixture.png')]);
    assert.equal(result.manifestPath, null);
    assert.equal(existsSync(join(outDir, '64x64-png')), false);
  } finally {
    rmSync(presetDir, { recursive: true, force: true });
  }
});

test('compile() honours the ladder a preset declares in theme.yaml', async (t) => {
  const presetDir = writeFixturePreset({ output: '  sizes: [32, 96]\n  formats: [png]\n' });
  const outDir = join(presetDir, 'out');
  try {
    let result;
    try {
      result = await compile({ presetDir, outDir });
    } catch (err) {
      if (isBrowserMissing(err)) {
        t.skip(`Chromium not launchable in this environment: ${err.message}`);
        return;
      }
      throw err;
    }
    assert.deepEqual(
      result.rungs.map((r) => r.dir),
      ['32x32-png', '96x96-png'],
    );
  } finally {
    rmSync(presetDir, { recursive: true, force: true });
  }
});

test('compile() fails rather than shipping a label it had to ellipsize', async (t) => {
  // The capsule holds ~12 characters at full size and the render shrinks the
  // text to a legibility floor before giving up. Past that the CSS would quietly
  // clip it with an ellipsis — a wrong icon that fails nothing. This is the test
  // that makes `maxLength: 12` in the schema a visual rule and not a guess.
  const presetDir = writeFixturePreset({ label: 'WWWWWWWWWWWW' });
  const outDir = join(presetDir, 'out');
  try {
    await assert.rejects(
      () => compile({ presetDir, size: 64, outDir }),
      (err) => {
        if (isBrowserMissing(err)) {
          t.skip(`Chromium not launchable in this environment: ${err.message}`);
          return true;
        }
        assert.match(err.message, /still overflows its capsule/);
        assert.match(err.message, /key "fixture"/);
        return true;
      },
    );
  } finally {
    rmSync(presetDir, { recursive: true, force: true });
  }
});

test('every label in the deck preset fits — rendered, not counted', async (t) => {
  // The deck preset is the one that actually ships. Rendering it at the device
  // rung is the only way to know its labels survive; a character count said
  // MARKFOR/ENTITLE/CONTROL were necessary, and measuring said they never were.
  try {
    const { written } = await compile({
      size: 100,
      outDir: join(mkdtempSync(join(tmpdir(), 'icon-compiler-labels-')), 'out'),
    });
    assert.ok(written.length > 0);
  } catch (err) {
    if (isBrowserMissing(err)) {
      t.skip(`Chromium not launchable in this environment: ${err.message}`);
      return;
    }
    throw err;
  }
});
