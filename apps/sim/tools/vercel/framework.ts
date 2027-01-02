/**
 * The `framework` body value for Vercel's create- and update-project endpoints. Vercel has no
 * `other` slug: `null` selects the "Other" preset and turns off framework detection.
 */
export function vercelFrameworkValue(framework: string): string | null {
  const value = framework.trim()
  return value.toLowerCase() === 'other' ? null : value
}
