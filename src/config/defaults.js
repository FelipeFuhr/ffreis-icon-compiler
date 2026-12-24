// Baseline defaults merged under a preset's theme.yaml. The palette here mirrors
// the deck design; presets may override any accent or add new ones.
export const DEFAULT_SIZE = 100;

export const DEFAULT_PALETTE = {
  cyan: { hex: '#22d3ee', rgb: '34,211,238' },
  violet: { hex: '#a876ff', rgb: '168,118,255' },
  green: { hex: '#43e29b', rgb: '67,226,155' },
  amber: { hex: '#ffbd4a', rgb: '255,189,74' },
  red: { hex: '#ff5d7d', rgb: '255,93,125' },
};

export const DEFAULT_THEME = {
  size: DEFAULT_SIZE,
  palette: DEFAULT_PALETTE,
};

/**
 * Merge a preset theme over the defaults (shallow palette merge).
 *
 * Palette precedence, lowest to highest:
 *   DEFAULT_PALETTE  <  derivedPalette (generated; see config/derived.js)  <  theme.yaml
 * The preset's own theme.yaml still wins, so a preset is never *unable* to set a
 * colour — but overriding a derived one is an explicit, greppable act rather
 * than a hand-copy that quietly drifts from its source.
 *
 * There is deliberately NO default `fonts`: absent means "declared nothing",
 * which the render reads as an opt-out of font verification (render/fonts.js).
 * Defaulting it to a system stack here would make every preset look like it had
 * opted out on purpose. The key is carried through only when the preset set it —
 * themeSchema is `additionalProperties: false`, so rebuilding the object without
 * this would silently drop a declared stack before anything could check it.
 *
 * @param {object} [theme]           parsed theme.yaml
 * @param {object} [derivedPalette]  palette from the preset's derived.json overlay
 */
export function withDefaults(theme = {}, derivedPalette = {}) {
  const merged = {
    size: theme.size ?? DEFAULT_THEME.size,
    palette: { ...DEFAULT_PALETTE, ...derivedPalette, ...(theme.palette ?? {}) },
  };
  if (theme.fonts !== undefined) {
    merged.fonts = theme.fonts;
  }
  // Same carry-through rule as `fonts`, and for the same reason: themeSchema is
  // `additionalProperties: false`, so rebuilding the object without this would
  // drop a declared ladder before anything could read it — the build would then
  // quietly write the default rungs instead of the ones the preset asked for.
  if (theme.output !== undefined) {
    merged.output = theme.output;
  }
  return merged;
}
