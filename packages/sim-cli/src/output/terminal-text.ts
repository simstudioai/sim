const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
function graphemes(value: string): Array<{ segment: string; index: number }> {
  return [...GRAPHEME_SEGMENTER.segment(value)].map(({ segment, index }) => ({ segment, index }))
}

export function displayWidth(value: string): number {
  let width = 0
  for (const part of graphemes(value.replace(/\u001b\[[0-9;:]*m/gu, ''))) {
    width += graphemeWidth(part.segment)
  }
  return width
}
function graphemeWidth(value: string): number {
  if (!value || value === '\n') return 0
  if (/^\p{Mark}+$/u.test(value)) return 0
  if (value.includes('\u200d') || /\p{Extended_Pictographic}/u.test(value)) return 2
  const codePoint = value.codePointAt(0) ?? 0
  if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0
  return isWideCodePoint(codePoint) ? 2 : 1
}
function isWideCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd))
  )
}
