import { AsyncLocalStorage } from 'node:async_hooks'
import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'

/**
 * The person whose personal files (such as tool outputs saved under `copilot/`) the current tool
 * call may read. A run nobody is acting in, such as a schedule or a workspace API key run, still
 * carries a `userId` (the workspace's billed account), and that person's own files are not the
 * run's to read.
 */
const personalFileOwner = new AsyncLocalStorage<string | undefined>()

/** Whether a run `principal` started is `userId`'s own; one without a principal acts for its user. */
export function isRunOfUser(principal: Principal | undefined, userId: string | undefined): boolean {
  return !principal || resolvePrincipalSubjectUserId(principal) === userId
}

/**
 * Whether a tool call runs for its own user, by the rule that decides who owns the files a tool
 * saves outside a run (`resolveCopilotUserId`), so a turn can read what it saved.
 */
export function isToolCallOfUser(context: InternalToolOperationContext): boolean {
  const origin = context.executorDelegationOrigin
  return origin?.principal
    ? isRunOfUser(origin.principal, context.userId)
    : (origin?.subjectUserId ?? context.userId) === context.userId
}

/** Runs a tool call with its file reads scoped to the person it runs for. */
export function withPersonalFileOwner<T>(context: InternalToolOperationContext, run: () => T): T {
  return personalFileOwner.run(isToolCallOfUser(context) ? context.userId : undefined, run)
}

/**
 * What bounds a file read made for the current tool call: the run's workspace, where none grants
 * no workspace file, and the user's personal files only when the call runs for them, which is
 * never outside a call.
 */
export function toolFileReadBounds(reader: { userId: string; workspaceId: string | undefined }) {
  return {
    workspaceId: reader.workspaceId ?? null,
    personalFiles: personalFileOwner.getStore() === reader.userId,
  }
}
