/** The transcript line a link names, if it is a link to this meeting. */
export function linkedLine(href: string, meetingPath: string): number | null {
  if (!URL.canParse(href, window.location.origin)) return null
  const { pathname, searchParams } = new URL(href, window.location.origin)
  const line = searchParams.get('line')
  return pathname === meetingPath && line !== null && /^\d{1,7}$/.test(line) ? Number(line) : null
}
