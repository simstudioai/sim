/**
 * Detects the CSV delimiter from a header line by frequency (comma, tab, or semicolon). Client-safe,
 * so the file viewer and server-streamed previews split rows the same way.
 */
export function detectDelimiter(line: string): string {
  const commaCount = (line.match(/,/g) || []).length
  const tabCount = (line.match(/\t/g) || []).length
  const semiCount = (line.match(/;/g) || []).length
  if (tabCount > commaCount && tabCount > semiCount) return '\t'
  if (semiCount > commaCount) return ';'
  return ','
}
