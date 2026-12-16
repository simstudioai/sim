import { foldedEmail, member, user } from '@sim/db/schema'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { OrganizationPerson } from '@/lib/glean/import/organization'

/** The members who made these links in Glean, by the verified email the two share. */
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
    /** Two accounts can differ only in the case of their email. The same one is always found. */
    .orderBy(asc(user.id))
  const creators = new Map<string, OrganizationPerson>()
  for (const { email, ...owner } of rows) if (!creators.has(email)) creators.set(email, owner)
  return creators
}
