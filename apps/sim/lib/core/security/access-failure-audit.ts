import { AuditAction, AuditResourceType, recordAccessDenied } from '@sim/audit'
import { db } from '@sim/db'
import { chat, publicShare, workflow, workspaceFiles } from '@sim/db/schema'
import { createLogger, getRequestContext } from '@sim/logger'
import { eq } from 'drizzle-orm'
import type { DeploymentAuthKind } from '@/lib/core/security/deployment'

const logger = createLogger('DeploymentAccessAudit')

/** What a visitor of a protected chat or shared file presented and had refused. */
type RefusedDeploymentCredential = 'password' | 'email_code' | 'sso_identity'

/**
 * Records a wrong password or email code, or a signed-in person who is not on the allow-list. The
 * visitor may belong to another organization, so the entry carries their address and never an
 * email. Never throws, and settles after the visitor is answered.
 */
export function recordDeploymentAccessFailure(
  kind: DeploymentAuthKind,
  resourceId: string,
  credential: RefusedDeploymentCredential
): void {
  const record = kind === 'chat' ? recordChatAccessFailure : recordFileShareAccessFailure
  void record(resourceId, credential).catch((error) => {
    logger.error('Failed to record a refused visitor', { error, kind, resourceId })
  })
}

async function recordChatAccessFailure(
  chatId: string,
  credential: RefusedDeploymentCredential
): Promise<void> {
  const [row] = await db
    .select({ title: chat.title, workspaceId: workflow.workspaceId })
    .from(chat)
    .innerJoin(workflow, eq(workflow.id, chat.workflowId))
    .where(eq(chat.id, chatId))
    .limit(1)
  if (!row?.workspaceId) return
  recordAccessDenied({
    key: `${chatId}:${credential}`,
    params: {
      workspaceId: row.workspaceId,
      actorId: null,
      action: AuditAction.CHAT_ACCESS_FAILED,
      resourceType: AuditResourceType.CHAT,
      resourceId: chatId,
      resourceName: row.title,
      description: `Refused a visitor to chat "${row.title}"`,
      metadata: { credential },
      request: servedRequest(),
    },
  })
}

async function recordFileShareAccessFailure(
  shareId: string,
  credential: RefusedDeploymentCredential
): Promise<void> {
  const [row] = await db
    .select({
      workspaceId: publicShare.workspaceId,
      fileId: workspaceFiles.id,
      fileName: workspaceFiles.originalName,
    })
    .from(publicShare)
    .innerJoin(workspaceFiles, eq(workspaceFiles.id, publicShare.resourceId))
    .where(eq(publicShare.id, shareId))
    .limit(1)
  if (!row?.workspaceId) return
  recordAccessDenied({
    key: `${shareId}:${credential}`,
    params: {
      workspaceId: row.workspaceId,
      actorId: null,
      action: AuditAction.FILE_SHARE_ACCESS_FAILED,
      resourceType: AuditResourceType.FILE,
      resourceId: row.fileId,
      resourceName: row.fileName,
      description: `Refused a visitor to shared file "${row.fileName}"`,
      metadata: { credential, shareId },
      request: servedRequest(),
    },
  })
}

function servedRequest() {
  const headers = getRequestContext()?.headers
  return headers ? { headers } : undefined
}
