/** The single-letter avatar initial for an organization (e.g. "Acme" → "A"). */
export function getOrganizationInitial(name: string): string {
  return (name.trim()[0] || 'O').toUpperCase()
}
