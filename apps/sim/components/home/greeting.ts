/**
 * The cookie that carries the browser's IANA time zone to the server, so Home's greeting is in the
 * server HTML instead of appearing after hydration. Set by {@link rememberTimeZone}.
 */
export const TIMEZONE_COOKIE = 'timezone'

const TIMEZONE_COOKIE_PATTERN = new RegExp(`(?:^|;\\s*)${TIMEZONE_COOKIE}=([^;]*)`)

/** Home's time-of-day greeting for a 0–23 `hour`. */
export function greetingAt(hour: number): string {
  if (hour < 12) return 'Good morning'
  return hour < 18 ? 'Good afternoon' : 'Good evening'
}

/** Writes the browser's time zone to {@link TIMEZONE_COOKIE} when the cookie holds another. */
export function rememberTimeZone() {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
  if (!timeZone) return
  if (document.cookie.match(TIMEZONE_COOKIE_PATTERN)?.[1] === timeZone) return
  document.cookie = `${TIMEZONE_COOKIE}=${timeZone}; path=/; max-age=31536000; samesite=lax`
}
