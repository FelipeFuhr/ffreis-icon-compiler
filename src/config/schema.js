// Config contract for the icon compiler. theme.yaml + keys.yaml validate against
// these before any render happens (compiler == typed contract, not a script).
import Ajv from 'ajv';

const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });

/** Named accent colors. hex drives strokes/glyph glow; rgb ("r,g,b") drives rgba() glows. */
const paletteEntrySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['hex', 'rgb'],
  properties: {
    hex: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
    rgb: { type: 'string', pattern: '^\\d{1,3},\\d{1,3},\\d{1,3}$' },
  },
};

/**
 * Declared label typography: ONE family name per entry, most-preferred first
 * (never a comma-separated stack in a single string — hence no comma in the
 * pattern). The render verifies every non-system family it is given; see
 * render/fonts.js for why a declaration is checked and a system stack is not.
 */
const fontFamilySchema = {
  type: 'string',
  // Letters/digits/space/_/- only: a family name, not a CSS fragment. Keeps a
  // declared value from escaping the `font-family` rule page-template.js emits.
  pattern: '^-?[A-Za-z0-9][A-Za-z0-9 _-]*$',
  maxLength: 64,
};

/**
 * The preset's default output ladder: which sizes, in which formats, a plain
 * `build` writes. Optional — a preset that omits it gets `output/ladder.js`'s
 * defaults, and `--size`/`--sizes`/`--formats` override it either way.
 *
 * It lives in the theme rather than in the CLI because the ladder a consumer
 * needs is a property of that consumer (the deck needs a 100px PNG for the
 * device AND bigger rungs for the software deck), not of whoever happens to be
 * typing the build command.
 */
const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sizes: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { type: 'integer', minimum: 16, maximum: 2048 },
    },
    formats: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
    },
    // Only meaningful for the lossy formats; PNG ignores it.
    quality: { type: 'integer', minimum: 1, maximum: 100 },
  },
};

/** A theme: palette (named accents) + default output size/ladder + rem design base. */
export const themeSchema = {
  $id: 'theme',
  type: 'object',
  additionalProperties: false,
  required: ['palette'],
  properties: {
    // Output edge length in px (also the rem design unit). Default lives in defaults.js.
    size: { type: 'integer', minimum: 16, maximum: 2048 },
    output: outputSchema,
    // OPTIONAL. Omitting it (or declaring only a system stack) opts out of font
    // verification deliberately: there is no webfont behind such a family to check.
    fonts: {
      type: 'array',
      items: fontFamilySchema,
      uniqueItems: true,
      maxItems: 8,
    },
    palette: {
      type: 'object',
      minProperties: 1,
      additionalProperties: paletteEntrySchema,
    },
  },
};

/**
 * A preset's GENERATED overlay (`derived.json`) — palette entries and per-key
 * accents whose source of truth is outside this repo. See config/derived.js.
 */
export const derivedSchema = {
  $id: 'derived',
  type: 'object',
  additionalProperties: false,
  required: ['palette', 'accents'],
  properties: {
    _generated: { type: 'string' },
    source: { type: 'string' },
    palette: { type: 'object', additionalProperties: paletteEntrySchema },
    // key id -> palette name. The name must exist in the merged palette (checked
    // in the compiler, where the merge result is known).
    accents: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
  },
};

/** A key definition: which glyph, which accent, label + optional nav badge. */
export const keySchema = {
  $id: 'key',
  type: 'object',
  additionalProperties: false,
  required: ['id', 'glyph'],
  properties: {
    // Output basename: compiler writes <id>.png. Matches the deck.yaml icon stem.
    id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$' },
    label: { type: 'string', maxLength: 12 },
    // OPTIONAL: omit it to take the accent from the preset's derived.json overlay
    // (see config/derived.js). Whichever way it resolves, it must name a key in
    // the merged palette — both are enforced in the compiler, which knows the merge.
    accent: { type: 'string' },
    nav: { type: 'boolean' }, // draws the page-navigation badge
    doubleBorder: { type: 'boolean' }, // draws a second, inset accent ring
    glyph: {
      type: 'object',
      additionalProperties: false,
      required: ['source', 'name'],
      properties: {
        source: { type: 'string', enum: ['fontawesome', 'simpleicons', 'ai'] },
        name: { type: 'string', minLength: 1 },
      },
    },
  },
};

export const keysSchema = {
  $id: 'keys',
  type: 'object',
  additionalProperties: false,
  required: ['keys'],
  properties: {
    keys: { type: 'array', minItems: 1, items: keySchema },
  },
};

const compiledTheme = ajv.compile(themeSchema);
const compiledKeys = ajv.compile(keysSchema);
const compiledDerived = ajv.compile(derivedSchema);

function run(validator, data) {
  const valid = validator(data);
  return { valid, errors: valid ? [] : (validator.errors ?? []) };
}

/** @returns {{valid: boolean, errors: object[]}} */
export const validateTheme = (data) => run(compiledTheme, data);

/** @returns {{valid: boolean, errors: object[]}} */
export const validateKeys = (data) => run(compiledKeys, data);

/** @returns {{valid: boolean, errors: object[]}} */
export const validateDerived = (data) => run(compiledDerived, data);
