/** Count separators using only this candidate's field boundaries. */
function inspectHeader(line: string, delimiter: string) {
  let count = 0
  let fieldStart = true
  let quoted = false
  let hasQuotedField = false

  for (let i = line.charCodeAt(0) === 0xfeff ? 1 : 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char !== '"') continue
      if (line[i + 1] === '"') {
        i++
        continue
      }
      quoted = false
      while (line[i + 1] === ' ') i++
      if (i + 1 === line.length || line[i + 1] === delimiter) hasQuotedField = true
      continue
    }

    // The preview parser permits literal quotes inside unquoted fields.
    if (char === delimiter) {
      count++
      fieldStart = true
    } else if (char !== ' ') {
      quoted = fieldStart && char === '"'
      fieldStart = false
    }
  }
  return { delimiter, count, hasQuotedField: count > 0 && hasQuotedField }
}

/**
 * Detects the CSV delimiter (comma, semicolon or tab) from a header line. A delimiter that
 * bounds a complete quoted field wins over punctuation inside that field; otherwise the most
 * frequent one wins, with ties going to comma, then semicolon. Client-safe, so the file viewer
 * and server-streamed previews pick the same delimiter.
 */
export function detectDelimiter(line: string): string {
  const header = line.endsWith('\r') ? line.slice(0, -1) : line
  let best = inspectHeader(header, ',')
  for (const delimiter of [';', '\t']) {
    const candidate = inspectHeader(header, delimiter)
    if (
      candidate.hasQuotedField !== best.hasQuotedField
        ? candidate.hasQuotedField
        : candidate.count > best.count
    ) {
      best = candidate
    }
  }
  return best.delimiter
}
