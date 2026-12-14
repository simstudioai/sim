import type { member, organization, user, userStats } from '@sim/db/schema'
import type { InferSelectModel } from 'drizzle-orm'

type AdminOrganizationSource = Pick<
  InferSelectModel<typeof organization>,
  | 'id'
  | 'name'
  | 'slug'
  | 'kind'
  | 'logo'
  | 'orgUsageLimit'
  | 'storageUsedBytes'
  | 'createdAt'
  | 'updatedAt'
>

export function toAdminOrganization(org: AdminOrganizationSource) {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    kind: org.kind,
    logo: org.logo,
    orgUsageLimit: org.orgUsageLimit,
    storageUsedBytes: org.storageUsedBytes,
    createdAt: org.createdAt.toISOString(),
    updatedAt: org.updatedAt.toISOString(),
  }
}

type Member = InferSelectModel<typeof member>
type UserStats = InferSelectModel<typeof userStats>
type User = InferSelectModel<typeof user>

/** A member row joined with its user and (left-joined) usage stats. */
interface AdminMemberDetailRow {
  id: Member['id']
  userId: Member['userId']
  organizationId: Member['organizationId']
  role: Member['role']
  createdAt: Member['createdAt']
  userName: User['name']
  userEmail: User['email']
  currentUsageLimit: UserStats['currentUsageLimit'] | null
  billingBlocked: UserStats['billingBlocked'] | null
}

export function toAdminMemberDetail(row: AdminMemberDetailRow, usageByUser: Map<string, number>) {
  return {
    id: row.id,
    userId: row.userId,
    organizationId: row.organizationId,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
    userName: row.userName,
    userEmail: row.userEmail,
    currentPeriodCost: (usageByUser.get(row.userId) ?? 0).toString(),
    currentUsageLimit: row.currentUsageLimit,
    billingBlocked: row.billingBlocked ?? false,
  }
}
