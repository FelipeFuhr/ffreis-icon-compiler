// Compiler orchestration — the module the CLI calls.
//
// Contract:
//   compile({ presetDir, size, sizes, formats, quality, outDir, only, templateDir })
//     -> Promise<{ written: string[], rungs, manifestPath, warnings }>
//     1. Load presetDir/theme.yaml + keys.yaml (js-yaml) + the optional generated
//        presetDir/derived.json overlay (config/derived.js).
//     2. Merge theme with defaults + the overlay palette (withDefaults); apply
//        `size` override if given.
//     3. Validate: validateTheme / validateKeys — throw readable errors on invalid.
//        Resolve each key's accent (own, else overlay); assert it exists in
//        theme.palette and that every key.id is unique.
//     4. createResolver({ glyphsDir: presetDir/glyphs/ai }).
//     5. Load templates/deck-key/component.{html,css} once.
//     6. Resolve the output LADDER (src/output/ladder.js) from sizes/formats, the
//        theme's own `output:` block, or the defaults.
//     7. createRenderer(); per key (optionally filtered by `only`): resolve glyph ->
//        buildPageHtml once -> renderToImage per rung (which verifies theme.fonts
//        resolved and auto-fits the label) -> write outDir/<rung>/<id>.<ext>.
//     8. close() the renderer; write manifest.json; return the written paths.
//
// renderAll() exposes the same pipeline returning in-memory buffers (used by the
// preview contact sheet) so the browser and validation aren't duplicated.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';
import yaml from 'js-yaml';
import { validateTheme, validateKeys } from './config/schema.js';
import { withDefaults } from './config/defaults.js';
import { loadDerived, withResolvedAccents } from './config/derived.js';
import { createResolver } from './glyphs/resolver.js';
import { buildPageHtml, DESIGN_PX } from './render/page-template.js';
import { createRenderer } from './render/renderer.js';
import {
  parseSizes,
  parseFormats,
  rungs as ladderRungs,
  hasDeviceRung,
  buildManifest,
  DEFAULT_QUALITY,
  FORMATS,
} from './output/ladder.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PRESET_DIR = join(REPO_ROOT, 'presets', 'deck');
const DEFAULT_TEMPLATE_DIR = join(REPO_ROOT, 'templates', 'deck-key');

/** Turn ajv errors into a single readable, multi-line message. */
function formatErrors(kind, errors) {
  const lines = errors.map((e) => `  - ${e.instancePath || '/'} ${e.message}`);
  return `${kind} config is invalid:\n${lines.join('\n')}`;
}

/** Load + validate theme/keys, build the resolver, read the templates once. */
function prepare({ presetDir = DEFAULT_PRESET_DIR, size, templateDir = DEFAULT_TEMPLATE_DIR } = {}) {
  const rawTheme = yaml.load(readFileSync(join(presetDir, 'theme.yaml'), 'utf8')) ?? {};
  const rawKeys = yaml.load(readFileSync(join(presetDir, 'keys.yaml'), 'utf8')) ?? {};
  const derived = loadDerived(presetDir);

  const theme = withDefaults(rawTheme, derived.palette);
  if (size !== undefined && size !== null) {
    theme.size = size;
  }

  const themeResult = validateTheme(theme);
  if (!themeResult.valid) {
    throw new Error(formatErrors('theme', themeResult.errors));
  }
  const keysResult = validateKeys(rawKeys);
  if (!keysResult.valid) {
    throw new Error(formatErrors('keys', keysResult.errors));
  }

  // Materialize each accent from the key or the overlay — throws if neither has one.
  const keys = withResolvedAccents(rawKeys.keys, derived);

  // Unique ids.
  const seen = new Set();
  for (const key of keys) {
    if (seen.has(key.id)) {
      throw new Error(`duplicate key id: "${key.id}"`);
    }
    seen.add(key.id);
  }
  // Accents must exist in the palette. An unknown one would render an unset CSS
  // var — a wrong-coloured icon that ships without failing anything.
  for (const key of keys) {
    if (!theme.palette[key.accent]) {
      throw new Error(`key "${key.id}" uses accent "${key.accent}" not in theme.palette`);
    }
  }

  const resolve = createResolver({ glyphsDir: join(presetDir, 'glyphs', 'ai') });
  const componentHtml = readFileSync(join(templateDir, 'component.html'), 'utf8');
  const componentCss = readFileSync(join(templateDir, 'component.css'), 'utf8');

  return { theme, keys, resolve, componentHtml, componentCss };
}

/** Keep only the keys whose id is in `only` (array of ids); pass-through if empty. */
function filterKeys(keys, only) {
  if (!only || only.length === 0) return keys;
  const wanted = new Set(only);
  return keys.filter((k) => wanted.has(k.id));
}

/**
 * The page HTML for every selected key, built once.
 *
 * Hoisted out of the render loop because it is pure and rung-independent: the
 * component lays out at DESIGN_PX whatever the output size, so re-running the
 * glyph resolver and the template per rung would do identical work N times and,
 * worse, leave open the possibility of two rungs disagreeing about the artwork.
 */
function pagesFor(prepared, only) {
  const { theme, resolve, componentHtml, componentCss } = prepared;
  return filterKeys(prepared.keys, only).map((def) => ({
    def,
    html: buildPageHtml({ componentHtml, componentCss, glyphSvg: resolve(def.glyph), def, theme }),
  }));
}

/**
 * Render each selected key at every rung, reusing a single browser.
 *
 * Rung-major (all keys at one rung, then the next) rather than key-major: the
 * renderer caches one browser context per SIZE, so this order touches each
 * context once instead of thrashing between them.
 *
 * @returns {Promise<Array<{ rung: object, images: Array<{ id: string, buffer: Buffer }> }>>}
 */
async function renderRungs(prepared, only, rungList, quality) {
  const { theme } = prepared;
  const pages = pagesFor(prepared, only);
  const renderer = createRenderer();
  try {
    const out = [];
    for (const rung of rungList) {
      const images = [];
      for (const { def, html } of pages) {
        const buffer = await renderer.renderToImage({
          html,
          size: rung.size,
          format: rung.format,
          quality,
          selector: '.deck-key',
          // Declared typography is verified in the browser, where "did this family
          // actually resolve" is the only place the question can be answered.
          fonts: theme.fonts,
          keyId: def.id,
        });
        images.push({ id: def.id, buffer });
      }
      out.push({ rung, images });
    }
    return out;
  } finally {
    await renderer.close();
  }
}

/**
 * Render each selected key to a PNG buffer at the theme's own size.
 *
 * Carries each key's `label` out alongside its pixels: the preview sheet shows
 * it as the caption, and reading it off the definition here keeps the sheet from
 * re-parsing the preset just to learn what it is looking at.
 */
async function renderList(prepared, only) {
  const rung = { size: prepared.theme.size, format: 'png', ext: 'png' };
  const [first] = await renderRungs(prepared, only, [rung], DEFAULT_QUALITY);
  const labels = new Map(filterKeys(prepared.keys, only).map((k) => [k.id, k.label ?? '']));
  return first.images.map(({ id, buffer }) => ({ id, png: buffer, label: labels.get(id) ?? '' }));
}

/**
 * Load + validate a preset without rendering (no browser). Used by `validate`.
 * @returns {{ valid: boolean, message: string }}
 */
export function validatePreset({ presetDir, size, templateDir } = {}) {
  try {
    prepare({ presetDir, size, templateDir });
    return { valid: true, message: 'OK' };
  } catch (err) {
    return { valid: false, message: err.message };
  }
}

/**
 * Render every (or `only`) key to a PNG buffer in memory. Same validation +
 * pipeline as compile(), without touching disk. Used by the preview contact sheet.
 * @returns {Promise<Array<{ id: string, png: Buffer }>>}
 */
export async function renderAll({ presetDir, size, only, templateDir } = {}) {
  const prepared = prepare({ presetDir, size, templateDir });
  return renderList(prepared, only);
}

/**
 * Resolve the ladder this build writes, from (highest precedence first) the
 * explicit `sizes`/`formats` arguments, the preset theme's own `output:` block,
 * then `output/ladder.js`'s defaults.
 *
 * `size` (singular) is the legacy single-rung form and is kept working: it pins
 * the ladder to exactly one rung AND selects the flat output layout, so every
 * caller written against `--size N --out <dir>` keeps getting `<dir>/<id>.png`.
 */
function resolveLadder({ size, sizes, formats, quality, theme }) {
  const declared = theme.output ?? {};
  if (size !== undefined && size !== null && sizes === undefined) {
    return {
      rungs: ladderRungs([size], parseFormats(formats ?? declared.formats)),
      quality: quality ?? declared.quality ?? DEFAULT_QUALITY,
      flat: true,
    };
  }
  return {
    rungs: ladderRungs(
      parseSizes(sizes ?? declared.sizes),
      parseFormats(formats ?? declared.formats),
    ),
    quality: quality ?? declared.quality ?? DEFAULT_QUALITY,
    flat: false,
  };
}

/**
 * Compile a preset's keys to image files on disk.
 *
 * Output layout:
 *   laddered (default)  <out>/<size>x<size>-<ext>/<id>.<ext>  + <out>/manifest.json
 *   flat (`size` given) <out>/<id>.<ext>
 *
 * The laddered layout mirrors `ffreis-opendeck-config/icons/` (`100x100-png/`,
 * `85x85-jpg/`) so a build drops straight into that repo. The manifest records
 * which rungs exist, so a consumer picks a rung by reading it rather than by
 * globbing directory names and hoping.
 *
 * @param {object} [opts]
 * @param {string} [opts.presetDir]   preset root (theme.yaml + keys.yaml + glyphs/ai)
 * @param {number} [opts.size]        single-rung override; also selects the flat layout
 * @param {string|number[]} [opts.sizes]    ladder sizes, e.g. "100,256,512"
 * @param {string|string[]} [opts.formats]  ladder formats, e.g. "png,webp"
 * @param {number} [opts.quality]     quality for the lossy formats (1-100)
 * @param {string} [opts.outDir]      output root (default dist/<preset>)
 * @param {string[]} [opts.only]      restrict to these key ids
 * @param {string} [opts.templateDir] deck-key template dir (default templates/deck-key)
 * @returns {Promise<{ written: string[], rungs: object[], manifestPath: string|null, warnings: string[] }>}
 */
export async function compile({
  presetDir,
  size,
  sizes,
  formats,
  quality,
  outDir,
  only,
  templateDir,
} = {}) {
  const resolvedPresetDir = presetDir ?? DEFAULT_PRESET_DIR;
  const presetName = basename(resolvedPresetDir);
  const prepared = prepare({ presetDir: resolvedPresetDir, size, templateDir });
  const ladder = resolveLadder({ size, sizes, formats, quality, theme: prepared.theme });

  const defaultRoot = join(REPO_ROOT, 'dist', presetName);
  const root = outDir ?? (ladder.flat ? join(defaultRoot, String(size)) : defaultRoot);

  const warnings = [];
  // A deck build that dropped the one rung the Fifine D6 can decode would break
  // the physical deck at the next sync with nothing in the output saying so.
  // Warn, never fail: a non-deck preset has no business being told about a D6,
  // and `--only` renders are legitimately partial.
  if (!ladder.flat && !hasDeviceRung(ladder.rungs)) {
    warnings.push(
      'ladder has no 100x100 PNG rung — that is the only one `ffreis-deck` decodes',
    );
  }

  const rendered = await renderRungs(prepared, only, ladder.rungs, ladder.quality);

  const written = [];
  for (const { rung, images } of rendered) {
    const dir = ladder.flat ? root : join(root, rung.dir);
    mkdirSync(dir, { recursive: true });
    for (const { id, buffer } of images) {
      const outPath = join(dir, `${id}.${FORMATS[rung.format].ext}`);
      writeFileSync(outPath, buffer);
      written.push(outPath);
    }
  }

  let manifestPath = null;
  if (!ladder.flat) {
    manifestPath = join(root, 'manifest.json');
    const manifest = buildManifest({
      preset: presetName,
      designPx: DESIGN_PX,
      keys: filterKeys(prepared.keys, only),
      rungs: ladder.rungs,
      quality: ladder.quality,
    });
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  return { written, rungs: ladder.rungs, manifestPath, warnings };
}
