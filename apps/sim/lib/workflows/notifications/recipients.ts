import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { getUsersWithPermissions } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('WorkflowNotificationRecipients')

export interface NotificationRecipient {
  email: string
  name: string | null
}

/**
 * The owner first, then the workspace admins, deduped on lowercased email so
 * someone who is both receives one message, and capped at `limit`.
 *
 * The two lookups are independent and each failure is contained: losing one
 * must not zero out the other, or a blip in either turns the notice back into
 * the silent event it exists to prevent.
 */
export async function resolveOwnerAndAdminRecipients(
  ownerUserId: string | null,
  workspaceId: string | null,
  limit: number
): Promise<NotificationRecipient[]> {
  const recipients: NotificationRecipient[] = []
  const seen = new Set<string>()

  const add = (email: string | null, name: string | null) => {
    if (!email) return
    const key = email.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    recipients.push({ email, name })
  }

  if (ownerUserId) {
    try {
      const ownerRows = await db
        .select({ email: user.email, name: user.name })
        .from(user)
        .where(eq(user.id, ownerUserId))
        .limit(1)
      add(ownerRows[0]?.email ?? null, ownerRows[0]?.name ?? null)
    } catch (error) {
      logger.error('Failed to resolve owner for notification', error, { ownerUserId })
    }
  }

  if (workspaceId) {
    try {
      const members = await getUsersWithPermissions(workspaceId)
      for (const member of members) {
        if (member.permissionType !== 'admin') continue
        add(member.email, member.name)
      }
    } catch (error) {
      logger.error('Failed to resolve workspace admins for notification', error, { workspaceId })
    }
  }

  return recipients.slice(0, limit)
}
