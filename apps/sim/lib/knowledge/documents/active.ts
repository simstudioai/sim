import { document } from '@sim/db/schema'
import { eq, isNull } from 'drizzle-orm'

/** A document that is live: not excluded by a person, archived or deleted. */
export const ACTIVE_DOCUMENT_CONDITIONS = [
  eq(document.userExcluded, false),
  isNull(document.archivedAt),
  isNull(document.deletedAt),
] as const
