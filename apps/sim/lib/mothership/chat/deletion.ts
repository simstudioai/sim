import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { enqueueChatBackendCleanup } from '@/lib/cleanup/chat-backend-cleanup'
import { collectChatFiles } from '@/lib/cleanup/chat-files'
import { setLockTimeout } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'
import { stopLiveRunsTx, type StoppedRun } from '@/lib/mothership/async-runs/repository'
import { conversations } from '@/lib/mothership/chat/kind'
import { lockChatOwnersTx, readChatOwnersTx } from '@/lib/mothership/chat/lock-owners'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'

/** How long a chat deletion waits for any one lock, as long as one admission statement may take. */
const DELETION_LOCK_TIMEOUT_MS = 10_000

interface DeletedChatOwner {
  workspaceId: string | null
  organizationId: string | null
}

/**
 * Bounds the deletion's lock waits, then locks the chat's owners. Only waits are bounded: purging a
 * long chat's rows may itself take longer.
 */
async function lockForDeletionTx(
  tx: DbTransaction,
  chat: { chatId: string; userId: string }
): Promise<void> {
  await setLockTimeout(tx, DELETION_LOCK_TIMEOUT_MS)
  await lockChatOwnersTx(tx, await readChatOwnersTx(tx, chat))
}

/**
 * Moves a Mothership chat to Recently Deleted and stops its live runs in the same
 * transaction, so the chat cannot be deleted while a run keeps working in it and a restore
 * cannot revive the run. Null when the chat was not the user's, or was already deleted.
 */
export async function softDeleteMothershipChat(params: {
  chatId: string
  userId: string
}): Promise<DeletedChatOwner | null> {
  const deleted = await db.transaction(async (tx) => {
    await lockForDeletionTx(tx, params)
    const [chat] = await tx
      .update(copilotChats)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(copilotChats.id, params.chatId),
          eq(copilotChats.userId, params.userId),
          conversations(),
          isNull(copilotChats.deletedAt)
        )
      )
      .returning({
        workspaceId: copilotChats.workspaceId,
        organizationId: copilotChats.organizationId,
      })
    if (!chat) return null
    return { chat, stoppedRuns: await stopLiveRunsTx(tx, { chatIds: [params.chatId] }) }
  })
  if (!deleted) return null
  deliverRunStops(deleted.stoppedRuns)
  return deleted.chat
}

/**
 * Permanently deletes a copilot chat and stops its live runs in the caller's transaction, which also
 * queues the purge of what lives outside Sim's rows: the copilot backend's chat data, the chat's
 * stored files, and its inline images (swept by prefix when the purge runs, so one published after
 * this read goes too). The file keys are read under the chat row's lock, so no message or file
 * naming the chat can commit between that read and the delete that cascades them away, and the
 * purge is recorded exactly when the delete commits. The caller delivers the stops once it has.
 * Its lock timeout lasts for the rest of the caller's transaction. Null when the chat was not the
 * user's.
 */
export async function deleteCopilotChatTx(
  tx: DbTransaction,
  params: { chatId: string; userId: string }
): Promise<{ chat: DeletedChatOwner; stoppedRuns: StoppedRun[] } | null> {
  const owned = and(eq(copilotChats.id, params.chatId), eq(copilotChats.userId, params.userId))
  await lockForDeletionTx(tx, params)
  const [chat] = await tx
    .select({
      workspaceId: copilotChats.workspaceId,
      organizationId: copilotChats.organizationId,
    })
    .from(copilotChats)
    .where(owned)
    .for('update')
  if (!chat) return null
  /** Collected before the delete cascades the run, message and file rows away. */
  const stoppedRuns = await stopLiveRunsTx(tx, { chatIds: [params.chatId] })
  await enqueueChatBackendCleanup(tx, {
    chatIds: [params.chatId],
    files: await collectChatFiles([params.chatId], tx),
  })
  await tx.delete(copilotChats).where(owned)
  return { chat, stoppedRuns }
}

/** {@link deleteCopilotChatTx} on its own. */
export async function deleteCopilotChat(params: {
  chatId: string
  userId: string
}): Promise<DeletedChatOwner | null> {
  const deleted = await db.transaction((tx) => deleteCopilotChatTx(tx, params))
  if (!deleted) return null
  deliverRunStops(deleted.stoppedRuns)
  return deleted.chat
}
