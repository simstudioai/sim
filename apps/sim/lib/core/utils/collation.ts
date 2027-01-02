/**
 * Compares two strings by code point, the order of their UTF-8 bytes and so of PostgreSQL's
 * `COLLATE "C"`. Use it wherever rows a query paged with `COLLATE "C"` are merged, sliced or turned
 * into a cursor in JavaScript: `compareStrings` orders by UTF-16 code unit, which disagrees once a
 * string holds a character beyond the basic plane, and a page boundary can then skip a row.
 *
 * @example
 * ['\u{1F600}', '\uFF21'].sort(compareCodePoints) // ['\uFF21', '\u{1F600}']
 */
export function compareCodePoints(left: string, right: string): number {
  let leftIndex = 0
  let rightIndex = 0
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftPoint = left.codePointAt(leftIndex) ?? 0
    const rightPoint = right.codePointAt(rightIndex) ?? 0
    if (leftPoint !== rightPoint) return leftPoint < rightPoint ? -1 : 1
    leftIndex += leftPoint > 0xffff ? 2 : 1
    rightIndex += rightPoint > 0xffff ? 2 : 1
  }
  const leftDone = leftIndex >= left.length
  const rightDone = rightIndex >= right.length
  return leftDone === rightDone ? 0 : leftDone ? -1 : 1
}
