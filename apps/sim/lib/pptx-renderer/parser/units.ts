/**
 * Unit conversion utilities for OOXML / PPTX.
 *
 * PPTX uses several unit systems:
 *   - EMU (English Metric Units): 1 inch = 914400 EMU
 *   - Points: 1 inch = 72 pt
 *   - Hundredths of a point: used for font sizes
 *   - 60000ths of a degree: used for angles
 *   - 100000ths (percentage): used for scale factors
 */

/** EMU to pixels (at 96 DPI). */
export function emuToPx(emu: number): number {
  return (emu / 914400) * 96
}

/** OOXML angle (60000ths of a degree) to degrees. */
export function angleToDeg(angle: number): number {
  return angle / 60000
}

/** OOXML percentage (100000ths) to a decimal fraction (0..1 range for 0%..100%). */
export function pctToDecimal(pct: number): number {
  return pct / 100000
}
