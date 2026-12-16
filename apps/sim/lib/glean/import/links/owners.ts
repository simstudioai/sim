import { foldedEmail, member, user } from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { OrganizationPerson } from '@/lib/glean/import/organization'

/**
 * The members who made these links in Glean, by the verified email the two share. The emails are in
 * lower case, as a listing gives them.
 */
export async function findCreators(
  executor: DbOrTx,
  organizationId: string,
  emails: readonly string[]
): Promise<Map<string, OrganizationPerson>> {
  if (emails.length === 0) return new Map()
  const email = foldedEmail(user.email)
  const rows = await executor
    .select({ userId: user.id, name: user.name, email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, organizationId),
        eq(user.emailVerified, true),
        inArray(email, [...emails])
      )
    )
  const creators = new Map<string, OrganizationPerson>()
  const shared = new Set<string>()
  for (const { email, ...person } of rows) {
    if (creators.has(email)) shared.add(email)
    creators.set(email, person)
  }
  /** Accounts can differ only in the case of their email, and then nothing says which one it is. */
  for (const email of shared) creators.delete(email)
  return creators
}
