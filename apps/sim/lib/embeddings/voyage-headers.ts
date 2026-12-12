import packageJson from '@/package.json'

/**
 * Headers Voyage reads from every request (SDK 0.6.1+): `X-Voyage-Model` repeats the body's
 * `model`, and `X-Voyage-Wrapper` names the integration wrapping the API as `name/version`.
 * Sim calls the REST API directly, so it keeps its own `User-Agent` and never sends a
 * `voyageai-*` one.
 */
export function voyageRequestHeaders(apiKey: string, model: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'X-Voyage-Model': model,
    'X-Voyage-Wrapper': `sim/${packageJson.version}`,
  }
}
