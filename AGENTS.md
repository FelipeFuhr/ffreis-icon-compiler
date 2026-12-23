# AGENTS.md — ffreis-icon-compiler

Non-obvious constraints and conventions for agents working in this repo. Read
this before your first edit.

## What this is

A **config-driven icon compiler**. Pipeline, per key:

```
definition {glyph:{source,name}, accent, label, badge?, nav?}
  → glyph resolver ({source,name} → inline <svg viewBox="0 0 64 64" fill="currentColor">)
  → template (deck-key HTML/CSS, rem units, --accent/--accent-rgb vars) + glyph
  → Playwright render @ each LADDER rung (rem design; sizes/formats are config)
  → PNG / WebP / JPEG per rung, + manifest.json
```

The **compiler** (`src/`) is generic. A **preset** (`presets/deck/`) is data:
`keys.yaml` (definitions) + `theme.yaml` (palette + size) + the optional generated
`derived.json` + `glyphs/ai/*.svg` (bespoke). Website presets come later — do not
bake deck assumptions into `src/`.

## Hard constraints

- **The DEVICE rung is `100x100-png`, and only PNG.** The Fifine D6 engine
  (`ffreis-deck`) decodes PNG only, then JPEG-encodes for the device itself. The
  ladder may carry any other rung alongside it — bigger sizes for the software
  deck, WebP for web surfaces — but a deck build that drops `100x100-png`, or
  swaps it for `100x100-webp`, breaks the physical deck at the next sync.
  `hasDeviceRung()` warns about exactly that; it warns rather than fails because
  a non-deck preset has no business being told about a D6.
- **A rung is rendered, never resampled.** `deviceScaleFactor = size/DESIGN_PX`
  means every rung comes out of the vector source at its own precision. Do not
  "optimize" the ladder by scaling one rung down into another — that reintroduces
  the exact softness the ladder exists to remove.
- **A label that would be ellipsized fails the build.** `component.css` has
  `text-overflow: ellipsis` as the last-resort visual guarantee, but
  `render/label-fit.js` shrinks the text to a legibility floor first and throws
  if it still overflows. Never "fix" a long label by shortening it to a
  character count — measure it; the capsule holds ~12 characters at full size,
  and the hand-shortened `MARKFOR`/`ENTITLE`/`CONTROL` labels were guarding a
  budget that was never real.
- **Design in `rem`, not `px`.** The component is authored against a 100-unit
  design where the key is `16rem`. Output size is configurable by scaling the
  root font-size / Playwright `deviceScaleFactor` — never by editing layout.
- **Glyphs are `viewBox="0 0 64 64"`, `fill="currentColor"`.** Every adapter
  (fontawesome, simpleicons, ai) MUST normalize to that box + currentColor so the
  template controls color/size uniformly. For `ai` this is now **enforced, not
  described**: a missing root `fill` is supplied, and a hardcoded `fill`/`stroke`
  colour (attribute or inline `style`) is a hard error rather than a silent
  rewrite. Paint with `currentColor`, or `none` + a `currentColor` stroke.
- **Never commit a font binary.** The fleet `hygiene-binary-files` hook rejects
  every binary MIME with no allowlist. A theme declaring a family it has no
  `@font-face` for fails the render by design (see below) — the fix is to drop
  the declaration, not to smuggle in a typeface.
- **A declared font is verified; an undeclared one is a declared exception.**
  `theme.fonts` is optional. Declaring a non-system family makes the render
  assert that family actually resolved in Chromium, read off the page's
  `FontFaceSet` — never `document.fonts.check()`, which returns `true` for a
  family the browser has never heard of (a fallback can render it), so a guard
  built on it never fires. Declaring nothing, or only `system-ui`/`sans-serif`/
  `-apple-system`/`ui-*`, skips the check on purpose. `withDefaults()` must keep
  carrying `fonts` through the merge: `themeSchema` is
  `additionalProperties: false`, so dropping the key there disarms the whole
  guard silently (there is a test for exactly that).
- **Config validates before render.** `src/config/schema.js` is the contract;
  `keys.yaml`/`theme.yaml`/`derived.json` must pass it. Extend the schema
  (upstream) rather than bypassing validation.
- **Never hand-write a value the workspace registry owns.** The deck's `ws-*`
  keys take their accent NAME (registry.yaml) and its hex (palette.json) from
  `ffreis-workspace-manager` via the generated `presets/deck/derived.json`
  (`npm run sync:deck`). `keys.yaml` keeps only what is this repo's: id, label,
  glyph. Adding `accent:` back to a `ws-*` key, or re-listing a registry colour
  in `theme.yaml`, fails a test by name — those two lists diverged (11 of 12)
  the first time they both existed.
- **The build reads the committed snapshot, never the registry.** This repo is
  public and standalone; the private fleet is absent in CI and in other clones.
  Reading it when present would make the same commit render different icons on
  different machines — silently, and visually. Only the staleness check touches
  the fleet, and it skips (with a reason) when it isn't there.

- **Output geometry is asserted, not assumed.** `deviceScaleFactor` is
  fractional at the production size (100/256 = 0.390625) over a 16rem box with
  sub-pixel CSS geometry, and the deck consumes a fixed-geometry key, so a
  rounding change would ship silently. `test/compile.test.js` reads width/height
  out of the written PNG's own IHDR and asserts `size x size`. Keep that assert.

## Declared variation (`flags/flags.json`)

`flags/flags.json` declares the points of deliberate variation this repo gates:
`font-integrity`, `output-dimensions` and `output-gate-exists` are enforcing and
each names the real seam that enforces it; `contrast-aa` is declared **off** with
a reasoned exception, because nothing here computes a contrast ratio and accents
arrive from an external snapshot with no legibility floor. A flag naming a gate
that does not exist is the exact failure the file prevents — add one only with
the seam already in place. The registry schema lives upstream in
`ffreis-platform-standards`; do **not** inline a private copy of its validator
here.

## The contract (owned by the skeleton — build against these)

- `src/config/schema.js` — ajv schemas + `validateTheme` / `validateKeys`.
- `src/glyphs/resolver.js` — `createResolver({ glyphsDir }) → resolve({source,name}) → svgString`.
  Dispatches to `fontawesome.js` / `simple-icons.js` / `ai.js`. Each adapter
  exports the documented signature; fill the stub, keep the signature.
- `src/render/page-template.js`, `src/render/renderer.js`, `src/compiler.js`,
  `src/cli.js` — engine stubs; implement to the documented signatures.
- `templates/deck-key/component.{html,css}` — visual template; central glyph
  slot is `.deck-key__icon`.

## Workspace rules that apply here

- **License: MIT** (public shared package). Keep the MIT `LICENSE`.
- **Draft PRs only** (`gh pr create --draft`); never push to `main` except the
  initial scaffold. Feature branches: `feat/…`, `fix/…`, `chore/…`.
- **GitHub Actions is billing-paused fleet-wide** → the merge gate is LOCAL:
  `npm test` (node built-in test runner) + `node --check` (lefthook pre-commit).
  Actions runs will fail with a billing error — expected noise, not a blocker.
- **Scan-fix markers**: any change made to satisfy a linter/scanner carries a
  `// scan-fix(tool:rule): what — why` marker.

## Follow-ups (tracked, not blockers)

- `ws-tooling` + `ws-dashboard` icons are new here (both workspaces were added
  upstream on 2026-07-29). The deck's own config still has to reference them
  before they appear in the workspace picker — this repo only renders the PNGs.

- Add a `node-package` archetype to `ffreis-project-templates` (this repo was
  hand-scaffolded — no Copier template existed) and backfill `.copier-answers.yaml`.
- SHA-pin `.github/workflows/ci.yml` actions when billing resumes.
- Adopt the fleet standards lefthook `remotes:` block once it has a Node target set.
- Register in `ffreis-workspace-manager` (`ws add ffreis-icon-compiler --to ws-shared`).
