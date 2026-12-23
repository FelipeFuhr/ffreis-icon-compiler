// Playwright renderer.
//
// Contract:
//   createRenderer() -> { renderToImage, renderToPng, close }
//   renderToImage({ html, size, format = 'png', quality, selector = '.deck-key',
//                   fonts = [], keyId }) -> Promise<Buffer>
//     Launches (or reuses) ONE headless Chromium, sets page content to `html`,
//     waits for font loading to settle, verifies every family `fonts` declares
//     actually resolved, auto-fits the label, then captures the `selector`
//     element in `format` and returns a size x size Buffer.
//   renderToPng(...) is the PNG-only shorthand the preview path still uses.
//
// Crispness: page-template lays the key out at DESIGN_PX CSS px (16rem key,
// root font-size = DESIGN_PX/16). We rasterize at deviceScaleFactor = size /
// DESIGN_PX, so a DESIGN_PX element captures at exactly `size` device px. The
// deviceScaleFactor is fixed per browser context, so we cache one context per
// distinct size and reuse it (and a single page) across every key in a build.
// Every rung of a ladder is therefore RENDERED from the vector source at its own
// precision — never resampled from the rung below it.
//
// Formats: Chromium's own screenshot encoder covers PNG and JPEG. WebP it does
// not, so a WebP rung is re-encoded from the captured PNG by the browser's
// canvas encoder (same process, no image dependency, and no third codec to keep
// in sync) — see encodeViaCanvas.
import { chromium } from 'playwright';
import { DESIGN_PX } from './page-template.js';
import { verifiableFamilies, unresolvedFamilies, fontResolutionMessage } from './fonts.js';
import { FORMATS } from '../output/ladder.js';
import { fitLabelInPage, clippedLabelMessage, MIN_LABEL_REM, FIT_STEP_REM } from './label-fit.js';

/** Formats Chromium's element.screenshot() can encode directly. */
const NATIVE_SCREENSHOT_FORMATS = new Set(['png', 'jpeg']);

/**
 * Fail the render when a family the theme DECLARED did not actually resolve.
 *
 * Reads the FontFaceSet's entries, not `document.fonts.check()`: check() answers
 * "can this text be rendered" and returns true for an unknown family because a
 * fallback can render it, so a guard built on it never fires (render/fonts.js
 * carries the measurement). A theme that declares nothing, or only a system
 * stack, has nothing verifiable and is skipped on purpose.
 */
async function assertDeclaredFontsResolved(page, fonts) {
  const required = verifiableFamilies(fonts);
  if (required.length === 0) return;
  const faces = await page.evaluate(() =>
    Array.from(document.fonts).map((face) => ({ family: face.family, status: face.status })),
  );
  const unresolved = unresolvedFamilies(required, faces);
  if (unresolved.length > 0) {
    throw new Error(`renderToImage: ${fontResolutionMessage(unresolved, faces)}`);
  }
}

/**
 * Re-encode a captured PNG inside the page, via a canvas, into `mime`.
 *
 * The capture itself stays PNG (lossless) so the re-encode is the ONLY lossy
 * step — encoding twice would compound artifacts invisibly. `toDataURL` is
 * synchronous and keeps the whole thing in one evaluate round-trip; the image is
 * drawn at its natural size, so the rung's pixel dimensions are untouched.
 */
async function encodeViaCanvas(page, pngBuffer, mime, quality) {
  const dataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
  const encoded = await page.evaluate(
    async ({ src, type, q }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      // `alpha: false` deliberately. The capture is an element screenshot of an
      // opaque key over the page background, so there is no transparency to
      // keep — and an RGBA canvas makes Chromium emit the extended VP8X
      // container with a full ALPH chunk of 0xFF, paying for an alpha channel
      // that encodes nothing.
      canvas.getContext('2d', { alpha: false }).drawImage(img, 0, 0);
      const out = canvas.toDataURL(type, q);
      // A browser that cannot encode `type` silently returns a PNG data URL
      // rather than erroring — detect that here instead of writing a .webp
      // file full of PNG bytes.
      if (!out.startsWith(`data:${type};`)) {
        return { ok: false, got: out.slice(0, out.indexOf(';')) };
      }
      return { ok: true, base64: out.slice(out.indexOf(',') + 1) };
    },
    { src: dataUrl, type: mime, q: quality / 100 },
  );
  if (!encoded.ok) {
    throw new Error(
      `renderToImage: this Chromium cannot encode ${mime} (got "${encoded.got}") — ` +
        `drop that format from the ladder`,
    );
  }
  return Buffer.from(encoded.base64, 'base64');
}

/** @returns {{ renderToImage: Function, renderToPng: Function, close: () => Promise<void> }} */
export function createRenderer() {
  /** @type {import('playwright').Browser | null} */
  let browser = null;
  /** @type {Map<number, { context: import('playwright').BrowserContext, page: import('playwright').Page }>} */
  const bySize = new Map();

  async function ensureBrowser() {
    if (!browser) {
      browser = await chromium.launch({ headless: true });
    }
    return browser;
  }

  async function contextForSize(size) {
    const existing = bySize.get(size);
    if (existing) return existing;
    const b = await ensureBrowser();
    const deviceScaleFactor = size / DESIGN_PX;
    const context = await b.newContext({
      viewport: { width: DESIGN_PX, height: DESIGN_PX },
      deviceScaleFactor,
    });
    const page = await context.newPage();
    const entry = { context, page };
    bySize.set(size, entry);
    return entry;
  }

  async function renderToImage({
    html,
    size,
    format = 'png',
    quality = 92,
    selector = '.deck-key',
    fonts = [],
    keyId = '(unnamed)',
  }) {
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error(`renderToImage: invalid size ${size}`);
    }
    const spec = FORMATS[format];
    if (!spec) {
      throw new Error(`renderToImage: unknown format "${format}"`);
    }
    const { page } = await contextForSize(size);
    await page.setContent(html, { waitUntil: 'load' });
    // 'load' can fire before font loading settles, and capturing then rasterizes
    // the fallback face — the same commit producing different label pixels
    // depending on timing. Await the FontFaceSet before measuring or capturing.
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await assertDeclaredFontsResolved(page, fonts);

    // Auto-fit BEFORE the capture, and before any format branch: the fit is
    // measured in the DESIGN_PX layout, so it is identical on every rung and a
    // label can never be legible at one size and ellipsized at another.
    const fit = await page.evaluate(fitLabelInPage, {
      minRem: MIN_LABEL_REM,
      stepRem: FIT_STEP_REM,
    });
    if (!fit.fitted) {
      throw new Error(clippedLabelMessage(keyId, fit));
    }

    const element = await page.$(selector);
    if (!element) {
      throw new Error(`renderToImage: selector "${selector}" matched no element`);
    }
    // Element screenshot captures the element's box at the context's device scale
    // factor -> DESIGN_PX * (size/DESIGN_PX) = size device px.
    if (NATIVE_SCREENSHOT_FORMATS.has(format)) {
      return element.screenshot(
        format === 'jpeg' ? { type: 'jpeg', quality } : { type: 'png' },
      );
    }
    const png = await element.screenshot({ type: 'png' });
    return encodeViaCanvas(page, png, spec.mime, quality);
  }

  /** PNG-only shorthand — the shape the preview and the older callers use. */
  async function renderToPng(opts) {
    return renderToImage({ ...opts, format: 'png' });
  }

  async function close() {
    for (const { context } of bySize.values()) {
      await context.close();
    }
    bySize.clear();
    if (browser) {
      await browser.close();
      browser = null;
    }
  }

  return { renderToImage, renderToPng, close };
}
