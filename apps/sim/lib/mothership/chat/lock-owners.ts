import { copilotChats, organization, user, workspace } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'

/** The rows whose deletion cascades to a chat. */
interface ChatOwners {
  userId?: string
  workspaceId?: string | null
  organizationId?: string | null
}

/**
 * Holds the given owners of a chat against deletion, account first, before the caller locks the
 * chat itself. Leave out an owner the transaction already holds in a stronger mode.
 *
 * Deleting an account, workspace or organization locks its own row and then cascades to its chats.
 * A transaction that locks a chat and only then inserts a row referencing one of those owners (a
 * run, a Stop, a fork) takes the same locks in the opposite order, and the two deadlock. Call this
 * first in any such transaction, so it either finishes before the deletion or waits for it without
 * holding the chat.
 *
 * `key share` conflicts with deleting the owner, `FOR UPDATE`, and changing a column of a unique
 * key (an account's email, a workspace's Project). Never ask for a stronger lock on the same row
 * afterwards: one of those writers can queue in between, and the upgrade then deadlocks with it.
 */
export async function lockChatOwnersTx(tx: DbTransaction, owners: ChatOwners): Promise<void> {
  if (owners.userId) {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, owners.userId)).for('key share')
  }
  if (owners.workspaceId) {
    await tx
      .select({ id: workspace.id })
      .from(workspace)
      .where(eq(workspace.id, owners.workspaceId))
      .for('key share')
  }
  if (owners.organizationId) {
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, owners.organizationId))
      .for('key share')
  }
}

/** The owners to lock for a caller that knows only the chat and its person; none if it is not theirs. */
export async function readChatOwnersTx(
  tx: DbTransaction,
  chat: { chatId: string; userId: string }
): Promise<ChatOwners> {
  const [owners] = await tx
    .select({
      userId: copilotChats.userId,
      workspaceId: copilotChats.workspaceId,
      organizationId: copilotChats.organizationId,
    })
    .from(copilotChats)
    .where(and(eq(copilotChats.id, chat.chatId), eq(copilotChats.userId, chat.userId)))
    .limit(1)
  return owners ?? {}
}
