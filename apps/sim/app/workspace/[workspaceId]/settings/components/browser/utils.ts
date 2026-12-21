/** A saved login's site as people read it: the origin without its scheme. */
export function siteLabel(origin: string): string {
  return origin.replace(/^https?:\/\//, '')
}
