import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db, mothershipInboxAllowedSender } from '@sim/db'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'

interface InboxSenderChange {
  workspaceId: string
  actorId: string
}

/** Lets an address email the workspace inbox; `null` when it already may. */
export async function addInboxSender({
  workspaceId,
  actorId,
  email,
  label,
}: InboxSenderChange & { email: string; label?: string }) {
  const normalizedEmail = email.toLowerCase()
  const [existing] = await db
    .select({ id: mothershipInboxAllowedSender.id })
    .from(mothershipInboxAllowedSender)
    .where(
      and(
        eq(mothershipInboxAllowedSender.workspaceId, workspaceId),
        eq(mothershipInboxAllowedSender.email, normalizedEmail)
      )
    )
    .limit(1)
  if (existing) return null

  const [sender] = await db
    .insert(mothershipInboxAllowedSender)
    .values({
      id: generateId(),
      workspaceId,
      email: normalizedEmail,
      label: label || null,
      addedBy: actorId,
    })
    .returning()
  recordAudit({
    workspaceId,
    actorId,
    action: AuditAction.INBOX_SENDER_ADDED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: workspaceId,
    description: `Allowed ${normalizedEmail} to email the workspace inbox`,
    metadata: { senderId: sender.id, email: normalizedEmail },
  })
  return sender
}

/** Stops an address from emailing the workspace inbox. Removing one that is already gone is a no-op. */
export async function removeInboxSender({
  workspaceId,
  actorId,
  senderId,
}: InboxSenderChange & { senderId: string }): Promise<void> {
  const [removed] = await db
    .delete(mothershipInboxAllowedSender)
    .where(
      and(
        eq(mothershipInboxAllowedSender.id, senderId),
        eq(mothershipInboxAllowedSender.workspaceId, workspaceId)
      )
    )
    .returning({ email: mothershipInboxAllowedSender.email })
  if (!removed) return
  recordAudit({
    workspaceId,
    actorId,
    action: AuditAction.INBOX_SENDER_REMOVED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: workspaceId,
    description: `Stopped ${removed.email} from emailing the workspace inbox`,
    metadata: { senderId, email: removed.email },
  })
}
