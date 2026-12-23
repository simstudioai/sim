import { ROUTE_FAMILIES } from '@/lib/telemetry/route-families.generated'

/** Reported for a path no page matches (a 404, or a URL a proxy rewrites). */
const UNMATCHED_ROUTE_FAMILY = 'unmatched'

/** A catch-all page that only renders not-found inside its layout: a path it serves is still a 404. */
const NOT_FOUND_CATCH_ALL = '/[...unmatched]'

type RouteFamily = (typeof ROUTE_FAMILIES)[number] | typeof UNMATCHED_ROUTE_FAMILY

/** Every value a telemetry event may carry as its `route`. */
export const REPORTABLE_ROUTE_FAMILIES = [...ROUTE_FAMILIES, UNMATCHED_ROUTE_FAMILY] as const

/** How specific a pattern segment is: Next prefers a static segment, then a dynamic one, then a catch-all. */
function segmentRank(segment: string): number {
  if (segment.startsWith('[[...') || segment.startsWith('[...')) return 1
  return segment.startsWith('[') ? 2 : 3
}

/** True when `a` wins over `b` in Next's segment-by-segment precedence. */
function outranks(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return a.length > b.length
}

function matches(pattern: string[], path: string[]): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const segment = pattern[i]
    if (segment.startsWith('[[...')) return i === pattern.length - 1
    if (segment.startsWith('[...')) return i === pattern.length - 1 && path.length > i
    if (i >= path.length || (!segment.startsWith('[') && segment !== path[i])) return false
  }
  return pattern.length === path.length
}

/** Page patterns, most specific first, so the first match is the page Next would render. */
let patterns: Array<{ family: RouteFamily; segments: string[] }> | undefined

/**
 * The page pattern a pathname resolves to, such as `/workspace/[workspaceId]/settings/[section]`.
 * The result is always one of the generated page patterns, never text taken from the path, so ids,
 * names and tokens in the URL cannot leak through it.
 */
export function getRouteFamily(pathname: string): RouteFamily {
  patterns ??= ROUTE_FAMILIES.map((family) => {
    const segments = family.split('/').filter(Boolean)
    return { family, segments, ranks: segments.map(segmentRank) }
  })
    .sort((a, b) => (outranks(a.ranks, b.ranks) ? -1 : outranks(b.ranks, a.ranks) ? 1 : 0))
    .map(({ family, segments }) => ({ family, segments }))
  const path = pathname.split('/').filter(Boolean)
  const family = patterns.find(({ segments }) => matches(segments, path))?.family
  return family === undefined || family.endsWith(NOT_FOUND_CATCH_ALL)
    ? UNMATCHED_ROUTE_FAMILY
    : family
}
