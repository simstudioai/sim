import { db } from '@sim/db'
import { member, organization } from '@sim/db/schema'
import { asc, eq } from 'drizzle-orm'
import { APP_ENTRY_PATH, organizationRoutes } from '@/lib/navigation/paths'

/**
 * Where a person manages their own subscription in the product. A personal organization bills its
 * owner, so its Subscription page is theirs. A team member has no personal organization: their own
 * plan sits in General settings of the organization they land on, under Personal billing. Someone
 * in no organization yet goes to the app entry, which creates their first one.
 */
export async function personalBillingPath(userId: string): Promise<string> {
  const [landing] = await db
    .select({ organizationId: member.organizationId, kind: organization.kind })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt))
    .limit(1)
  if (!landing) return APP_ENTRY_PATH
  const routes = organizationRoutes(landing.organizationId)
  return landing.kind === 'personal'
    ? routes.settingsSection('billing')
    : routes.settingsSection('general')
}
