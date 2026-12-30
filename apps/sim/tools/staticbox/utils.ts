export const STATICBOX_API_ORIGIN = 'https://staticbox.co'

/** Authenticate requests to the StaticBox API with a project key. */
export function staticBoxHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}
