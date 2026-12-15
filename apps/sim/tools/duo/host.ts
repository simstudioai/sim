/** API hosts Duo serves customers from: commercial, Federal Moderate, and Federal High. */
const DUO_API_HOST = /^api-[a-z0-9-]+\.(?:duosecurity\.com|duofederal\.com|duofederalhigh\.cisco)$/

/**
 * Normalizes a Duo API hostname, refusing anything that is not one of Duo's own API hosts so a
 * signed request can never leave for another server.
 */
export function normalizeDuoHost(value: string | undefined): string {
  const host = (value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
  if (!DUO_API_HOST.test(host)) {
    throw new Error('Duo API hostname must look like api-xxxxxxxx.duosecurity.com')
  }
  return host
}
