#!/usr/bin/env node
// CLI entrypoint. Hand-rolled argv parsing (no arg deps).
//
//   icon-compiler build    --preset <name> [--sizes 100,256,512] [--formats png,webp]
//                          [--quality <1-100>] [--size <n>] [--out <dir>] [--only <id,id>]
//   icon-compiler validate --preset <name> [--size <n>]
//   icon-compiler preview  --preset <name> [--size <n>] [--out <file.html>] [--only <id,id>]
//
// `--preset deck` resolves to presets/deck. Exit non-zero on any failure so it
// wires into CI / lefthook.
//
// `--sizes`/`--formats` write a LADDER: one directory per rung
// (`256x256-png/`, `512x512-webp/`, …) plus a `manifest.json` naming them. The
// legacy `--size <n>` still writes one size flat into `--out`, so callers
// written against it keep working. See src/output/ladder.js for why a ladder
// exists at all when the deck itself only ever draws one rung.
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { compile, renderAll, validatePreset } from './compiler.js';
import { parseSizes, parseFormats } from './output/ladder.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `icon-compiler <command> [options]

Commands:
  build    --preset <name> [--sizes <n,n,n>] [--formats <png,jpeg,webp>]
           [--quality <1-100>] [--size <n>] [--out <dir>] [--only <id,id>]
  validate --preset <name> [--size <n>]
  preview  --preset <name> [--size <n>] [--out <file.html>] [--only <id,id>]

build writes a ladder (one dir per size x format, plus manifest.json) unless
--size pins it to a single flat rung. Formats: png (lossless, what the deck
decodes), jpeg, webp. --quality applies to the lossy two only.`;

/** Parse "--key value" / "--key=value" flags into an object. */
function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[arg.slice(2)] = next;
        i += 1;
      } else {
        flags[arg.slice(2)] = true; // bare boolean flag
      }
    }
  }
  return flags;
}

function requirePreset(flags) {
  if (!flags.preset || flags.preset === true) {
    throw new Error('missing required --preset <name>');
  }
  return join(REPO_ROOT, 'presets', flags.preset);
}

function parseSize(flags) {
  if (flags.size === undefined) return undefined;
  const n = Number(flags.size);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`--size must be a positive integer (got "${flags.size}")`);
  }
  return n;
}

function parseQuality(flags) {
  if (flags.quality === undefined) return undefined;
  const n = Number(flags.quality);
  if (!Number.isInteger(n) || n < 1 || n > 100) {
    throw new Error(`--quality must be an integer 1..100 (got "${flags.quality}")`);
  }
  return n;
}

function parseOnly(flags) {
  if (!flags.only || flags.only === true) return undefined;
  return String(flags.only)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The display sizes the preview offers, in CSS px.
 *
 * Not arbitrary: 85 and 100 are the two rungs real hardware draws (the D6's own
 * key, and the PNG `ffreis-deck` decodes), and 220 is `deck-gui`'s
 * `MAX_CELL_POINTS` — the largest a key is ever painted on the software deck.
 * Being able to flip between them is the whole point of the sheet: an icon that
 * reads at 220 and mushes at 85 is a design problem you cannot see at one size.
 */
const PREVIEW_DISPLAY_SIZES = [85, 100, 140, 220];

/** Default RENDER size for the preview — the top of the deck preset's ladder. */
const PREVIEW_RENDER_SIZE = 512;

/**
 * Build one self-contained HTML contact sheet embedding each PNG as a data URI.
 *
 * The images are rendered at {@link PREVIEW_RENDER_SIZE} and scaled DOWN by the
 * page, never up — a preview that upscaled a 100px raster would misreport its
 * own artwork as soft, which is exactly the bug that made the software deck look
 * bad in the first place.
 */
function contactSheet(results, presetName, renderSize) {
  const cells = results
    .map(({ id, png, label }) => {
      const src = `data:image/png;base64,${png.toString('base64')}`;
      const caption = label ? `${id} &middot; ${label}` : id;
      return `    <figure><img alt="${id}" src="${src}" width="${renderSize}" height="${renderSize}"><figcaption>${caption}</figcaption></figure>`;
    })
    .join('\n');
  const buttons = PREVIEW_DISPLAY_SIZES.map(
    (px, i) =>
      `<button type="button" data-px="${px}"${i === 1 ? ' aria-pressed="true"' : ''}>${px}px</button>`,
  ).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>icon-compiler preview — ${presetName}</title>
<style>
  :root { --cell: 100px; }
  body { margin: 0; padding: 2rem; background: #0b1220; color: #e6edf6;
         font-family: system-ui, Arial, sans-serif; }
  header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 1rem;
           margin-bottom: 1.5rem; }
  h1 { font-size: 1.1rem; font-weight: 700; margin: 0; }
  .note { font-size: 0.78rem; color: #8ca0b8; margin: 0; }
  .sizes { display: flex; gap: 0.35rem; margin-left: auto; }
  .sizes button { font: inherit; font-size: 0.78rem; padding: 0.3rem 0.7rem;
                  color: #cfe0f2; background: #16233a; border: 1px solid #27384f;
                  border-radius: 999px; cursor: pointer; }
  .sizes button[aria-pressed="true"] { background: #2dd4bf; border-color: #2dd4bf;
                                       color: #06231f; font-weight: 700; }
  .grid { display: grid; gap: 1.25rem;
          grid-template-columns: repeat(auto-fill, minmax(calc(var(--cell) + 1.5rem), 1fr)); }
  figure { margin: 0; text-align: center; }
  /* Downscale only: the intrinsic width/height is the render size, and --cell is
     always <= it, so the browser never interpolates upward. */
  figure img { width: var(--cell); height: var(--cell); background: #050b13;
               border-radius: calc(var(--cell) / 8); }
  figcaption { margin-top: 0.5rem; font-size: 0.7rem; color: #9fb0c3;
               word-break: break-word; }
</style>
</head>
<body>
  <header>
    <h1>${presetName} — ${results.length} keys</h1>
    <p class="note">rendered at ${renderSize}px, displayed at <span id="cur">100</span>px
       (85 = D6 key, 100 = deck rung, 220 = deck-gui max cell)</p>
    <div class="sizes">${buttons}</div>
  </header>
  <div class="grid">
${cells}
  </div>
<script>
  const root = document.documentElement;
  const cur = document.getElementById('cur');
  for (const b of document.querySelectorAll('.sizes button')) {
    b.addEventListener('click', () => {
      for (const o of document.querySelectorAll('.sizes button')) o.removeAttribute('aria-pressed');
      b.setAttribute('aria-pressed', 'true');
      root.style.setProperty('--cell', b.dataset.px + 'px');
      cur.textContent = b.dataset.px;
    });
  }
</script>
</body>
</html>`;
}

async function cmdBuild(flags) {
  const presetDir = requirePreset(flags);
  const { written, rungs, manifestPath, warnings } = await compile({
    presetDir,
    size: parseSize(flags),
    sizes: flags.sizes,
    formats: flags.formats,
    quality: parseQuality(flags),
    outDir: flags.out && flags.out !== true ? flags.out : undefined,
    only: parseOnly(flags),
  });
  for (const warning of warnings) {
    console.warn(`warning: ${warning}`);
  }
  const perRung = written.length / Math.max(1, rungs.length);
  console.log(
    `Wrote ${written.length} files — ${perRung} icon(s) x ${rungs.length} rung(s): ` +
      rungs.map((r) => r.dir).join(', '),
  );
  if (manifestPath) {
    console.log(`Manifest: ${manifestPath}`);
  }
}

function cmdValidate(flags) {
  const presetDir = requirePreset(flags);
  const { valid, message } = validatePreset({ presetDir, size: parseSize(flags) });
  if (valid) {
    console.log(`OK — ${flags.preset} preset is valid`);
    return;
  }
  console.error(message);
  process.exit(1);
}

async function cmdPreview(flags) {
  const presetDir = requirePreset(flags);
  const renderSize = parseSize(flags) ?? PREVIEW_RENDER_SIZE;
  const results = await renderAll({
    presetDir,
    size: renderSize,
    only: parseOnly(flags),
  });
  const outFile =
    flags.out && flags.out !== true
      ? flags.out
      : join(REPO_ROOT, 'dist', flags.preset, 'preview.html');
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, contactSheet(results, flags.preset, renderSize));
  console.log(`Preview written to ${outFile} (${results.length} keys at ${renderSize}px)`);
}

async function main() {
  const [, , command, ...rest] = process.argv;
  const flags = parseFlags(rest);

  switch (command) {
    case 'build':
      await cmdBuild(flags);
      break;
    case 'validate':
      cmdValidate(flags);
      break;
    case 'preview':
      await cmdPreview(flags);
      break;
    case undefined:
    case '-h':
    case '--help':
    case 'help':
      console.log(USAGE);
      break;
    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
