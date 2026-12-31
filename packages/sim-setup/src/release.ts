import { toRecordOrNull } from '@sim/utils/object'
import { SETUP_USER_AGENT } from './version'

/**
 * Releases an upgrade must stop at, oldest first: each changes stored data in a way releases
 * before it cannot fully read, so the stack has to run it before moving past it. The
 * "Configuration changes by release" section of the upgrades guide explains each one.
 */
export const REQUIRED_STOPS = ['v0.9.80', 'v0.9.82'] as const

const LATEST_RELEASE_URL = 'https://api.github.com/repos/simstudioai/sim/releases/latest'

/** A `vX.Y.Z` release tag as its numeric parts, or `null` for anything else (`latest`, a sha). */
function releaseParts(tag: string): [number, number, number] | null {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/** Whether `tag` names a Sim release (`vX.Y.Z`). */
export function isReleaseTag(tag: string): boolean {
  return releaseParts(tag) !== null
}

function compareReleases(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/** The required stops an upgrade from release `from` straight to release `to` would skip. */
export function skippedStops(from: string, to: string): string[] {
  const start = releaseParts(from)
  const end = releaseParts(to)
  if (!start || !end) return []
  return REQUIRED_STOPS.filter((stop) => {
    const parts = releaseParts(stop)
    return parts !== null && compareReleases(start, parts) < 0 && compareReleases(parts, end) < 0
  })
}

/** Whether release `to` is older than release `from`, a downgrade across their migrations. */
export function isOlderRelease(to: string, from: string): boolean {
  const end = releaseParts(to)
  const start = releaseParts(from)
  return end !== null && start !== null && compareReleases(end, start) < 0
}

/** The newest Sim release tag, the one GitHub marks Latest, or `null` when it cannot be read. */
export async function fetchLatestRelease(timeoutMs = 10_000): Promise<string | null> {
  try {
    const response = await fetch(LATEST_RELEASE_URL, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': SETUP_USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    const tag = toRecordOrNull(await response.json())?.tag_name
    return typeof tag === 'string' && isReleaseTag(tag) ? tag : null
  } catch {
    return null
  }
}
