import { isSessionActive } from '@/lib/auth/session-liveness'
import {
  deleteCopilotApiKey,
  generateCopilotApiKey,
  type GeneratedCopilotApiKey,
} from '@/lib/mothership/server/api-keys'

/**
 * Generates a Chat API key for the session that asked for it, or deletes it again and returns null
 * if that session has ended by the time the key exists. Checked after the key exists, as for an API
 * key, so nothing that ends the session and revokes its keys can miss this one.
 */
export async function generateCopilotApiKeyForSession(
  { userId, sessionId }: { userId: string; sessionId?: string },
  name: string,
  audit?: Parameters<typeof generateCopilotApiKey>[2]
): Promise<GeneratedCopilotApiKey | null> {
  const key = await generateCopilotApiKey(userId, name, audit)
  if (!sessionId || (await isSessionActive({ kind: 'session', userId, sessionId }))) return key
  await deleteCopilotApiKey(userId, key.id)
  return null
}
