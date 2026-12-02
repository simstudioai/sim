import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { resolveEffectiveWorkspacePermission } from '@sim/platform-authz/workspace'
import { truncateAtCodePoint } from '@sim/utils/string'
import { inArray } from 'drizzle-orm'
import {
  type FileCommentEmailKind,
  fileCommentEmailSubject,
} from '@/components/emails/notifications'
import { renderFileCommentEmail } from '@/components/emails/render'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { workspaceResourceWebUrl } from '@/lib/resources'
import { getWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'

const logger = createLogger('FileCommentNotifications')

/** Most people one comment or mention emails, whatever its mention and participant count. */
const MAX_RECIPIENTS = 25
/** Most candidates whose access is checked, so a long thread of former members stays bounded. */
const MAX_CANDIDATES_CHECKED = 100
const QUOTE_PREVIEW_CHARS = 300
const COMMENT_PREVIEW_CHARS = 1000

/** When someone qualifies twice (mentioned in a reply to their own thread), the first kind wins. */
const KIND_PRIORITY: readonly FileCommentEmailKind[] = [
  'comment-mention',
  'document-mention',
  'reply',
]

/**
 * One comment event's emails: who acted, and the people to tell by why (mentioned in a comment,
 * tagged in the document, or replied to). Each person gets one email, for their strongest reason.
 */
export interface FileCommentNotification {
  workspaceId: string
  workspaceOrganizationId: string | null
  fileId: string
  actorId: string
  /** Candidate recipients by why they are being told; each person gets at most one email. */
  recipients: Partial<Record<FileCommentEmailKind, readonly string[]>>
  /** The thread to open from the email. Absent for a document mention. */
  threadId?: string
  quote?: string
  commentText?: string
}

/**
 * Whether `userId` may still open the file: a current member whose Files access is not withheld.
 * The same rule as `authorizeFileDocAccess` (lib/collab-doc/access.ts), reusing the organization
 * already resolved for this file instead of resolving it again per recipient; keep the two in step.
 */
async function canOpenFile(
  userId: string,
  notification: FileCommentNotification
): Promise<boolean> {
  const { workspaceId, workspaceOrganizationId } = notification
  const [role, withheld] = await Promise.all([
    resolveEffectiveWorkspacePermission(userId, workspaceId, workspaceOrganizationId),
    isWorkspaceCapabilityWithheld(userId, workspaceId, 'files.use', workspaceOrganizationId),
  ])
  return role !== null && !withheld
}

/**
 * Emails each eligible recipient once. Every recipient is re-checked against the workspace's
 * current access, so an email never shows a passage to someone who could not open the file.
 * Delivery is best-effort: a failed send is logged and the others still go out.
 */
export async function sendFileCommentNotifications(
  notification: FileCommentNotification
): Promise<void> {
  const kindOf = new Map<string, FileCommentEmailKind>()
  for (const kind of KIND_PRIORITY) {
    for (const id of notification.recipients[kind] ?? []) {
      if (id !== notification.actorId && !kindOf.has(id)) kindOf.set(id, kind)
    }
  }
  const candidates = [...kindOf.keys()].slice(0, MAX_CANDIDATES_CHECKED)
  if (candidates.length === 0) return

  const access = await Promise.all(candidates.map((id) => canOpenFile(id, notification)))
  const eligible = new Set(candidates.filter((_, index) => access[index]).slice(0, MAX_RECIPIENTS))
  if (eligible.size === 0) return

  const [people, file] = await Promise.all([
    db
      .select({ id: user.id, name: user.name, email: user.email })
      .from(user)
      .where(inArray(user.id, [...eligible, notification.actorId])),
    getWorkspaceFile(notification.workspaceId, notification.fileId, { throwOnError: true }),
  ])
  if (!file) return
  const actorName =
    people.find((person) => person.id === notification.actorId)?.name || 'A teammate'
  const url = workspaceResourceWebUrl(
    getBaseUrl(),
    notification.workspaceId,
    'file',
    notification.fileId
  )
  const link = notification.threadId
    ? `${url}?comment=${encodeURIComponent(notification.threadId)}`
    : url
  const quote = notification.quote
    ? truncateAtCodePoint(notification.quote, QUOTE_PREVIEW_CHARS)
    : undefined
  const commentText = notification.commentText
    ? truncateAtCodePoint(notification.commentText, COMMENT_PREVIEW_CHARS)
    : undefined

  const recipients = people.filter((person) => eligible.has(person.id))
  const results = await Promise.allSettled(
    recipients.map(async (recipient) => {
      const kind = kindOf.get(recipient.id) ?? 'reply'
      const html = await renderFileCommentEmail({
        kind,
        recipientName: recipient.name || undefined,
        actorName,
        fileName: file.name,
        quote,
        commentText,
        link,
      })
      return sendEmail({
        to: recipient.email,
        subject: fileCommentEmailSubject(kind, actorName, file.name),
        html,
        emailType: 'notifications',
      })
    })
  )
  const failed = results.filter(
    (result) => result.status === 'rejected' || !result.value.success
  ).length
  if (failed > 0) {
    logger.error('Failed to send some file comment notifications', {
      workspaceId: notification.workspaceId,
      fileId: notification.fileId,
      failed,
      total: recipients.length,
    })
  }
}
