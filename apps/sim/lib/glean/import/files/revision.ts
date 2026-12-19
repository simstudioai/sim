import { type SQL, sql, type SQLWrapper } from 'drizzle-orm'

/**
 * What the import remembers a file by, to see later whether anyone has changed it since: the time
 * its content was last saved. Here once for a file in hand and once for a query, as the same text.
 */
export const fileRevision = (contentUpdatedAt: Date): string => contentUpdatedAt.toISOString()

export const fileRevisionSql = (contentUpdatedAt: SQLWrapper): SQL<string> =>
  sql<string>`to_char(${contentUpdatedAt}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
