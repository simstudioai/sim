import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'

/**
 * Whether a chat's turns run for someone other than its owner: an inbox chat marked by
 * {@link markStandInChat}, or a benchmark's chat, which runs as its run-as user.
 */
export const standInSelection = sql<boolean>`(${copilotChats.config}->'standIn' IS NOT NULL OR ${copilotChats.config}->'benchmark' IS NOT NULL)`

/**
 * Marks a chat a turn ran in as a stand-in for someone other than its owner: an inbox message from
 * a sender Sim could not match to a member. A task such a turn schedules wakes later with no record
 * of the turn that asked, so the mark stays on the chat for good.
 */
export async function markStandInChat(chatId: string): Promise<void> {
  await db
    .update(copilotChats)
    .set({
      config: sql`coalesce(${copilotChats.config}, '{}'::jsonb) || '{"standIn":true}'::jsonb`,
    })
    .where(eq(copilotChats.id, chatId))
}

/**
 * Whether a later turn in the chat (a task's wake) is a stand-in, as {@link standInSelection}
 * defines it. A chat Sim cannot find, or none, counts as one. Any other chat is its owner's, so its
 * later turns are theirs.
 */
export async function isStandInChat(chatId: string | null | undefined): Promise<boolean> {
  if (!chatId) return true
  const [chat] = await db
    .select({ standIn: standInSelection })
    .from(copilotChats)
    .where(eq(copilotChats.id, chatId))
    .limit(1)
  return chat?.standIn ?? true
}
