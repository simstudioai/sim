import { backoffWithJitter } from '@sim/utils/retry'
import {
  createAbortError,
  sleepWithAbort,
} from '@/app/workspace/[workspaceId]/home/hooks/abort-signals'

const DETACHED_CHAT_RETRY_BASE_MS = 1000
const DETACHED_CHAT_RETRY_MAX_MS = 30_000

export interface DetachedChatResolution {
  chatId?: string
  terminal: boolean
}

/** Resolves a detached stream until it has a durable chat owner or reaches a terminal state. */
export async function waitForDetachedChatResolution(
  resolve: () => Promise<DetachedChatResolution>,
  signal: AbortSignal
): Promise<DetachedChatResolution> {
  let attempt = 1
  while (true) {
    if (signal.aborted) throw createAbortError(signal)
    const resolution = await resolve()
    if (signal.aborted) throw createAbortError(signal)
    if (resolution.chatId || resolution.terminal) return resolution
    await sleepWithAbort(
      backoffWithJitter(attempt, null, {
        baseMs: DETACHED_CHAT_RETRY_BASE_MS,
        maxMs: DETACHED_CHAT_RETRY_MAX_MS,
      }),
      signal
    )
    attempt++
  }
}
