const SCALEWAY_API_BASE_URL = 'https://api.scaleway.ai/v1'
const PROJECT_BASE_URL =
  /^https:\/\/api\.scaleway\.ai\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/v1$/

/** The base URL that scopes requests to a Scaleway Project, stored with the BYOK key. */
export function scalewayProjectBaseUrl(projectId: string): string {
  return `https://api.scaleway.ai/${projectId.toLowerCase()}/v1`
}

/** The Project ID in a stored base URL, or null when the key uses the default Project. */
export function scalewayProjectId(baseUrl: string | null | undefined): string | null {
  return baseUrl?.match(PROJECT_BASE_URL)?.[1] ?? null
}

/**
 * The base URL to call for a stored entry: its Project's, or the default Project's when it has none.
 *
 * @throws When the stored URL is not a Scaleway Project URL, so the key never goes to another host.
 */
export function resolveScalewayBaseUrl(baseUrl: string | null | undefined): string {
  if (!baseUrl) return SCALEWAY_API_BASE_URL
  if (!scalewayProjectId(baseUrl)) throw new Error('Invalid Scaleway Project URL')
  return baseUrl
}
