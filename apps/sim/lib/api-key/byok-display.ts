/**
 * Produces the existing partial BYOK display without returning the usable credential. An endpoint
 * entry saved without a key displays as empty.
 */
export function maskByokApiKey(key: string): string {
  if (!key) return ''
  if (key.length <= 8) return '•'.repeat(8)
  if (key.length <= 12) return `${key.slice(0, 4)}...${key.slice(-4)}`
  return `${key.slice(0, 6)}...${key.slice(-4)}`
}
