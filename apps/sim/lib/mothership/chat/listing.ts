import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { isPlainRecord } from '@sim/utils/object'
import { eq, type SQL, sql } from 'drizzle-orm'

/** Marks a chat its API caller did not ask to save: stored, so its id continues it, and never listed. */
export const UNLISTED_CHAT = { unlisted: true } as const

/** For every read that shows a person their chats. */
export function listedChats(): SQL {
  return sql`${copilotChats.config}->'unlisted' IS NULL`
}

/** The config of a chat made in the app from another: listed, whatever its source is. */
export function listedConfig(config: unknown): unknown {
  if (!isPlainRecord(config)) return config
  const { unlisted: _unlisted, ...listed } = config
  return listed
}

export async function listConversation(chatId: string): Promise<void> {
  await db
    .update(copilotChats)
    .set({ config: sql`${copilotChats.config} - 'unlisted'` })
    .where(eq(copilotChats.id, chatId))
}
