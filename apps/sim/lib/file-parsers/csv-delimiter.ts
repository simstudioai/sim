/**
 * Detects the CSV delimiter by counting commas, tabs and semicolons outside quoted headers.
 * Shared by the file viewer and server-streamed previews.
 */
export function detectDelimiter(line: string): string {
  let commaCount = 0
  let tabCount = 0
  let semiCount = 0
  let quoted = false
  let fieldStart = true
  for (let i = line.charCodeAt(0) === 0xfeff ? 1 : 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') i++
        else quoted = false
      }
      continue
    }

    // The preview parser permits literal quotes inside unquoted fields.
    if (char === '"' && fieldStart) quoted = true
    fieldStart = char === ',' || char === '\t' || char === ';'
    if (char === ',') commaCount++
    else if (char === '\t') tabCount++
    else if (char === ';') semiCount++
  }
  if (tabCount > commaCount && tabCount > semiCount) return '\t'
  if (semiCount > commaCount) return ';'
  return ','
}
