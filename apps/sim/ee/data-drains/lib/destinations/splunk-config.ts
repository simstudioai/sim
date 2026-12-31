import { stripTrailingSlashes } from '@sim/utils/string'
import { z } from 'zod'
import { validateExternalUrl } from '@/lib/core/security/input-validation'

const HEC_EVENT_PATH = '/services/collector/event'
const HEC_PATH_SUFFIX = /\/services\/collector(?:\/event)?$/
/** Splunk index names: lowercase letters, digits, `_` and `-`, not starting with `_` or `-`. */
const SPLUNK_INDEX_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/
const SPLUNK_SOURCETYPE_RE = /^[A-Za-z0-9_][A-Za-z0-9_:.-]{0,127}$/
const HEADER_INJECTION_RE = /[\r\n\0]/

/**
 * The HEC event endpoint for a configured URL. Accepts the bare HEC base URL or
 * one already ending in `/services/collector[/event]`, and keeps any path prefix
 * in front of it so HEC served behind a reverse proxy still resolves.
 */
export function splunkEventEndpoint(url: string): string {
  const parsed = new URL(url)
  const prefix = stripTrailingSlashes(parsed.pathname).replace(HEC_PATH_SUFFIX, '')
  return `${parsed.origin}${prefix}${HEC_EVENT_PATH}`
}

export const splunkConfigSchema = z.object({
  url: z
    .string()
    .trim()
    .url('url must be a valid URL')
    .max(2048, 'url must be at most 2048 characters')
    .refine(
      (value) => {
        if (!URL.canParse(value)) return false
        const url = new URL(value)
        return !url.username && !url.password && !url.search && !url.hash
      },
      { message: 'url must not include credentials, a query string, or a fragment' }
    )
    .refine((value) => validateExternalUrl(value, 'url', 'configuredEndpoint').isValid, {
      message: 'url must be HTTPS and not point at a private, loopback, or metadata address',
    }),
  index: z
    .string()
    .trim()
    .regex(SPLUNK_INDEX_RE, {
      message:
        'index must be lowercase letters, digits, underscores, or hyphens, starting with a letter or digit',
    })
    .optional(),
  sourcetype: z
    .string()
    .trim()
    .regex(SPLUNK_SOURCETYPE_RE, {
      message: 'sourcetype may contain letters, digits, underscores, colons, dots, and hyphens',
    })
    .optional(),
})

export const splunkCredentialsSchema = z.object({
  token: z
    .string()
    .trim()
    .min(1, 'token is required')
    .max(512, 'token must be at most 512 characters')
    .refine((value) => !HEADER_INJECTION_RE.test(value), {
      message: 'token cannot contain CR, LF, or NUL characters',
    }),
})
