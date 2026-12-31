import { isPrivateIpHost } from '@sim/security/ssrf'
import { z } from 'zod'

export const ZOOMINFO_API_BASE = 'https://api.zoominfo.com/gtm'
export const ZOOMINFO_TOKEN_URL = `${ZOOMINFO_API_BASE}/oauth/v1/token`

/**
 * Inline client credentials, or the token a saved ZoomInfo credential minted
 * in their place. `resolveZoomInfoAuth` requires one or the other.
 */
const zoomInfoAuthSchema = z.object({
  clientId: z.string().min(1, 'clientId is required').optional(),
  clientSecret: z.string().min(1, 'clientSecret is required').optional(),
  accessToken: z.string().min(1).max(16_384).optional(),
})

const zoomInfoProviderRequestSchema = zoomInfoAuthSchema.extend({
  path: z
    .string()
    .min(1, 'path is required')
    .refine(
      (path) =>
        !path.split(/[/\\]/).some((segment) => segment === '..' || segment === '.') &&
        !path.includes('#') &&
        !/%(?:2[eEfF]|5[cC]|23)/.test(path),
      {
        message:
          'path must not contain ".." or "." segments, "#", or percent-encoded path/fragment characters',
      }
    ),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('POST'),
  query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  body: z.unknown().optional(),
})

export type ZoomInfoAuth = z.output<typeof zoomInfoAuthSchema>
export const zoomInfoToolInputSchema = zoomInfoAuthSchema.passthrough()

export type ZoomInfoProviderRequest = z.output<typeof zoomInfoProviderRequestSchema>
export type ZoomInfoToolInput = z.output<typeof zoomInfoToolInputSchema>

const FORBIDDEN_HOSTS = new Set([
  'localhost',
  '0.0.0.0',
  '127.0.0.1',
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  '[::1]',
  '[::]',
])

export function assertSafeZoomInfoUrl(rawUrl: string, label: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`${label} must be a valid URL`)
  }
  if (parsed.protocol !== 'https:') throw new Error(`${label} must use https://`)
  const host = parsed.hostname.toLowerCase()
  if (FORBIDDEN_HOSTS.has(host)) throw new Error(`${label} host is not allowed`)
  if (isPrivateIpHost(host))
    throw new Error(`${label} host is not allowed (private/loopback range)`)
  if (host !== 'api.zoominfo.com') {
    throw new Error(`${label} host must be api.zoominfo.com`)
  }
  return parsed
}
