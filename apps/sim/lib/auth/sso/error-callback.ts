interface SsoErrorCallback {
  /** Where the sign-in was headed, so a retry still lands there. */
  callbackUrl: string
  /** The provider a sign-in link names, so a retry still reaches it. */
  providerId?: string | null
}

/**
 * The sign-in page a failed SSO sign-in returns to. `error` stays last: the SSO plugin appends some
 * of its errors with a raw `?`, which runs into the last parameter and would corrupt any other one.
 */
export function buildSsoErrorCallbackPath({ callbackUrl, providerId }: SsoErrorCallback): string {
  const params = new URLSearchParams({ callbackUrl })
  if (providerId) params.set('provider', providerId)
  params.set('error', 'sso_failed')
  return `/sso?${params.toString()}`
}

/** The plugin's own error when it appended one, with `&` or a raw `?`, else the generic one. */
export function readSsoErrorCode(searchParams: URLSearchParams): string | null {
  return searchParams.getAll('error').at(-1)?.split('?error=').at(-1) ?? null
}
