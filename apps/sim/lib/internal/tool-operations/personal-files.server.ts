import { AsyncLocalStorage } from 'node:async_hooks'
import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'

/**
 * Whose personal files (such as tool outputs saved under `copilot/`) the current tool call may
 * read. A run nobody is acting in, such as a schedule or a workspace API key run, still carries a
 * `userId` (the workspace's billed account), and that person's own files are not the run's to read.
 */
const personalFileOwner = new AsyncLocalStorage<string | undefined>()

/**
 * The call's user when they are the person it runs for, by the rule that decides who owns the
 * files a tool saves outside a run (`resolveCopilotUserId`), so a turn can read what it saved.
 */
function resolvePersonalFileOwner(context: InternalToolOperationContext): string | undefined {
  const origin = context.executorDelegationOrigin
  const subjectUserId = origin?.principal
    ? resolvePrincipalSubjectUserId(origin.principal)
    : (origin?.subjectUserId ?? context.userId)
  return subjectUserId === context.userId ? subjectUserId : undefined
}

/** Runs a tool call's file reads as the person `context` runs for. */
export function withPersonalFileOwner<T>(context: InternalToolOperationContext, run: () => T): T {
  return personalFileOwner.run(resolvePersonalFileOwner(context), run)
}

/** Whether the current tool call may read `userId`'s personal files; never outside a call. */
export function mayReadPersonalFiles(userId: string): boolean {
  return personalFileOwner.getStore() === userId
}
