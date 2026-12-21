import { getMemberOrganizationId } from '@/lib/auth/security-policy'

/**
 * The audit metadata that puts an account-level entry, which has no workspace, in the log of the
 * person's organization. Empty for someone in no organization.
 */
export async function memberOrganizationMetadata(
  userId: string
): Promise<{ organizationId?: string }> {
  const organizationId = await getMemberOrganizationId(userId)
  return organizationId ? { organizationId } : {}
}
