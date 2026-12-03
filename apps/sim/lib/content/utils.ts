import fs from 'fs/promises'
import { compareStrings } from '@sim/utils/string'

export async function ensureContentDirs(contentDir: string, authorsDir: string) {
  await fs.mkdir(contentDir, { recursive: true })
  await fs.mkdir(authorsDir, { recursive: true })
}

export function toIsoDate(value: Date | string | number): string {
  if (value instanceof Date) return value.toISOString()
  return new Date(value).toISOString()
}

/**
 * Newest first, with slug as the tie-breaker. Many posts share a publish date,
 * and the order they are read from disk differs between servers, so without
 * the tie-breaker paginated index pages list different posts on each request.
 */
export function byDateDesc<T extends { date: string; slug: string }>(a: T, b: T) {
  return new Date(b.date).getTime() - new Date(a.date).getTime() || compareStrings(a.slug, b.slug)
}

/** Most recent `updated ?? date` across a set of posts, or `undefined` if empty. */
export function latestModified<T extends { date: string; updated?: string }>(
  posts: T[]
): Date | undefined {
  return posts.length > 0
    ? new Date(Math.max(...posts.map((p) => new Date(p.updated ?? p.date).getTime())))
    : undefined
}
