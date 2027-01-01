/**
 * The cookie that carries the closed sidebar sections to the server, so the first paint draws
 * them closed instead of snapping them shut after hydration. It holds a URI-encoded JSON array of
 * section keys; `localStorage` stays the client's own copy.
 */
export const SIDEBAR_SECTIONS_COOKIE = 'sidebar_sections'

/** More than any sidebar has sections: a ceiling so a tampered cookie stays small. */
const MAX_SECTIONS = 64

/** The closed section keys in a `sidebar_sections` cookie value; anything malformed reads as none. */
export function parseSidebarSectionsCookie(value: string | undefined): string[] {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value.startsWith('[') ? value : decodeURIComponent(value))
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((entry): entry is string => typeof entry === 'string')
      .slice(0, MAX_SECTIONS)
  } catch {
    return []
  }
}

export function serializeSidebarSectionsCookie(collapsed: readonly string[]): string {
  return encodeURIComponent(JSON.stringify(collapsed.slice(-MAX_SECTIONS)))
}
