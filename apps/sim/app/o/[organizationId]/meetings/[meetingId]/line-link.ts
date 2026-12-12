import { getBaseUrl } from '@/lib/core/utils/urls'

/** The transcript line a link names, if it is a link to this meeting. */
export function linkedLine(href: string, meetingPath: string): number | null {
  if (!URL.canParse(href, getBaseUrl())) return null
  const base = new URL(getBaseUrl())
  const { origin, pathname, searchParams } = new URL(href, base)
  const line = searchParams.get('line')
  return origin === base.origin &&
    pathname === meetingPath &&
    line !== null &&
    /^\d{1,7}$/.test(line)
    ? Number(line)
    : null
}
