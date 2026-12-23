// Label auto-fit policy, and the browser-side routine that applies it.
//
// WHY THIS EXISTS
// `component.css` gives the label capsule a fixed `max-width` and the text
// `text-overflow: ellipsis`, so a label too wide for the capsule does not break
// the layout — it silently ships as `ENTITLEME…`. "Silently" is the problem: a
// clipped label is a wrong icon that fails nothing, and the pack already carried
// hand-shortened labels (MARKFOR, ENTITLE, CONTROL) chosen to stay under a
// character count nobody had measured. Measuring instead of guessing showed the
// capsule holds a 12-character label at full size, so the shortening was never
// needed.
//
// So the policy is two-part, and the order matters:
//   1. SHRINK the text (down to a legibility floor) until it fits the capsule.
//   2. If it STILL does not fit at the floor, fail the build.
// Ellipsis stays in the CSS as the last-resort visual guarantee, but a build
// that would actually use it never completes.
//
// Everything is measured in the DESIGN_PX layout (page-template.js), which is
// the same regardless of the output rung, so a given label fits identically at
// every size in the ladder — the fit is a property of the label, not of the rung.

/**
 * Smallest label font-size, in `rem` of the 16rem key, that still reads on the
 * device rung. At the deck's 100px rung 1rem is 6.25px, so the 0.95rem floor is
 * ~5.9 device px of bold uppercase — a touch under the 1.15rem default's 7.2px,
 * and the point past which the D6's own LCD stops resolving the strokes.
 */
export const MIN_LABEL_REM = 0.95;

/** Shrink step, in rem. Small enough to be invisible, coarse enough to terminate. */
export const FIT_STEP_REM = 0.0125;

/**
 * Shrink `.deck-key__label-text` until it fits its capsule, and report the result.
 *
 * Runs inside the page (passed to `page.evaluate`), so it must be
 * self-contained — every input arrives through the single argument rather than a
 * closure, because Playwright serializes the function source and the module
 * scope does not travel with it.
 *
 * @param {{ minRem: number, stepRem: number }} policy
 * @returns {{ fitted: boolean, label: string, fontRem: number, overflowPx: number }}
 */
export function fitLabelInPage({ minRem, stepRem }) {
  const text = document.querySelector('.deck-key__label-text');
  // A key with no label is not a failure: `label` is optional in the schema.
  if (!text) return { fitted: true, label: '', fontRem: 0, overflowPx: 0 };

  const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const startPx = parseFloat(getComputedStyle(text).fontSize);
  const minPx = minRem * rootPx;
  const stepPx = stepRem * rootPx;

  // `scrollWidth > clientWidth` is exactly the condition `text-overflow` acts
  // on: the capsule shrink-wraps its text until it hits `max-width`, so any
  // overflow means the capsule is already as wide as it is allowed to be.
  const overflows = () => text.scrollWidth > text.clientWidth;

  let px = startPx;
  while (overflows() && px - stepPx >= minPx) {
    px -= stepPx;
    text.style.fontSize = `${px}px`;
  }

  return {
    fitted: !overflows(),
    label: text.textContent ?? '',
    fontRem: px / rootPx,
    overflowPx: Math.max(0, text.scrollWidth - text.clientWidth),
  };
}

/**
 * The error a label that cannot fit even at the floor reports.
 *
 * Names the floor and the overflow so the fix is obvious from the message alone
 * — shorten the label by roughly this much — without the reader having to open
 * this file to learn what the budget is.
 */
export function clippedLabelMessage(keyId, fit) {
  return (
    `key "${keyId}": label ${JSON.stringify(fit.label)} still overflows its capsule by ` +
    `${fit.overflowPx}px at the ${MIN_LABEL_REM}rem legibility floor — it would ship ` +
    `ellipsized. Shorten the label (the capsule holds ~12 characters at full size).`
  );
}
