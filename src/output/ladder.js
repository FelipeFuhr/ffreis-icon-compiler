// The output ladder: which (size, format) rungs one build writes.
//
// WHY A LADDER AND NOT ONE SIZE
// The first consumer (the Fifine D6 via `ffreis-deck`) draws exactly one rung —
// 100x100 PNG — and that is a hardware fact, not a preference. But the same
// artwork is also shown by things with no such constraint: `deck-gui` (the
// software deck) paints a key up to 220 logical points, i.e. 440 device px on a
// 2x display, and a web surface wants a format the browser can stream. Shipping
// only the device rung forced every one of those to upscale a 100px raster, which
// is exactly the "icons are big but low pixel" complaint this module answers.
//
// A rung is rendered, never resampled: `render/page-template.js` lays the key out
// at DESIGN_PX CSS px in `rem` and the renderer rasterizes at
// `deviceScaleFactor = size / DESIGN_PX`, so every rung comes out of the vector
// source at its own full precision. A 512 rung is genuinely 512px of detail, not
// a 100px icon stretched.
//
// Rung directory names mirror the layout `ffreis-opendeck-config/icons/` already
// uses (`100x100-png/`, `85x85-jpg/`), so a ladder drops into that repo without
// inventing a second convention.

/**
 * The formats a rung may be written in.
 *
 * `ext` is the on-disk extension AND the suffix in the rung directory name, so
 * `jpeg` lands in `85x85-jpg/` — matching the deck icon pack's existing dirs
 * rather than introducing a parallel `-jpeg` spelling for the same thing.
 *
 * `lossy` says whether `quality` means anything for it; PNG ignores quality
 * entirely rather than silently accepting a number that does nothing.
 */
export const FORMATS = Object.freeze({
  png: { ext: 'png', mime: 'image/png', lossy: false },
  jpeg: { ext: 'jpg', mime: 'image/jpeg', lossy: true },
  webp: { ext: 'webp', mime: 'image/webp', lossy: true },
});

/** The rung every deck consumer is guaranteed: what `ffreis-deck` decodes. */
export const DEVICE_RUNG = Object.freeze({ size: 100, format: 'png' });

/** Default ladder when neither the CLI nor the preset names one. */
export const DEFAULT_SIZES = Object.freeze([100, 256, 512]);
export const DEFAULT_FORMATS = Object.freeze(['png']);

/** Default quality for the lossy formats (0-100). 92 is visually lossless here. */
export const DEFAULT_QUALITY = 92;

const MIN_SIZE = 16;
const MAX_SIZE = 2048;

/**
 * Parse `"100,256,512"` (or an array) into a sorted, de-duplicated size list.
 *
 * Sorted ascending so a manifest reads smallest-first and a consumer scanning
 * for "the first rung >= what I need" can stop at the first hit.
 *
 * @param {string|number[]|undefined} spec
 * @returns {number[]}
 */
export function parseSizes(spec) {
  if (spec === undefined || spec === null || spec === true) return [...DEFAULT_SIZES];
  const raw = Array.isArray(spec) ? spec : String(spec).split(',');
  const sizes = raw
    .map((s) => String(s).trim())
    .filter(Boolean)
    .map((s) => {
      const n = Number(s);
      if (!Number.isInteger(n) || n < MIN_SIZE || n > MAX_SIZE) {
        throw new Error(`size must be an integer ${MIN_SIZE}..${MAX_SIZE} (got "${s}")`);
      }
      return n;
    });
  if (sizes.length === 0) throw new Error('no sizes given');
  return [...new Set(sizes)].sort((a, b) => a - b);
}

/**
 * Parse `"png,webp"` (or an array) into a validated format list, in the order
 * {@link FORMATS} declares them so a manifest's rung order never depends on how
 * the flag happened to be typed.
 *
 * @param {string|string[]|undefined} spec
 * @returns {string[]}
 */
export function parseFormats(spec) {
  if (spec === undefined || spec === null || spec === true) return [...DEFAULT_FORMATS];
  const raw = Array.isArray(spec) ? spec : String(spec).split(',');
  const names = raw.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  if (names.length === 0) throw new Error('no formats given');
  for (const name of names) {
    if (!FORMATS[name]) {
      throw new Error(`unknown format "${name}" (known: ${Object.keys(FORMATS).join(', ')})`);
    }
  }
  const wanted = new Set(names);
  return Object.keys(FORMATS).filter((name) => wanted.has(name));
}

/**
 * The directory one rung is written to, relative to the build's out root:
 * `100x100-png`, `512x512-png`, `85x85-jpg`, `256x256-webp`.
 */
export function rungDirName(size, format) {
  const spec = FORMATS[format];
  if (!spec) throw new Error(`unknown format "${format}"`);
  return `${size}x${size}-${spec.ext}`;
}

/**
 * Expand sizes x formats into the rung list, sizes outer so one browser context
 * (one `deviceScaleFactor`, see render/renderer.js) serves every format at that
 * size before the build moves on.
 *
 * @returns {Array<{ size: number, format: string, ext: string, dir: string }>}
 */
export function rungs(sizes, formats) {
  const out = [];
  for (const size of sizes) {
    for (const format of formats) {
      out.push({ size, format, ext: FORMATS[format].ext, dir: rungDirName(size, format) });
    }
  }
  return out;
}

/**
 * True when the ladder includes the one rung `ffreis-deck` can actually decode.
 *
 * Used to WARN, never to fail: a preset that is not the deck (a website preset,
 * a one-off `--only` render) has no business being told about a Fifine D6. But a
 * deck build that quietly dropped its device rung would break the physical deck
 * at the next sync, with nothing in the output saying so.
 */
export function hasDeviceRung(ladderRungs) {
  return ladderRungs.some((r) => r.size === DEVICE_RUNG.size && r.format === DEVICE_RUNG.format);
}

/**
 * The build manifest: what was rendered, at which rungs, from which design base.
 *
 * Deliberately carries NO timestamp and no absolute path. This file is committed
 * alongside the icons in the consumer repo and diffed by a staleness check; a
 * clock in it would make every regeneration a spurious diff and train everyone
 * to ignore the one that mattered.
 *
 * @param {object} args
 * @param {string} args.preset      preset name (directory basename)
 * @param {number} args.designPx    the CSS-px design base every rung rendered from
 * @param {Array<{id: string, label?: string, accent: string}>} args.keys
 * @param {Array<{size: number, format: string, ext: string, dir: string}>} args.rungs
 * @param {number} args.quality     quality applied to the lossy rungs
 */
export function buildManifest({ preset, designPx, keys, rungs: ladderRungs, quality }) {
  return {
    _generated: 'GENERATED by `icon-compiler build` — do not edit by hand',
    preset,
    designPx,
    quality,
    deviceRung: rungDirName(DEVICE_RUNG.size, DEVICE_RUNG.format),
    rungs: ladderRungs.map(({ size, format, ext, dir }) => ({
      size,
      format,
      ext,
      dir,
      lossy: FORMATS[format].lossy,
    })),
    keys: keys.map(({ id, label, accent }) => ({ id, label: label ?? '', accent })),
  };
}
