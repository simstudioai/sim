import { mothershipChangelogInputSchema } from '@/lib/api/contracts/mothership-changelog'
import {
  getChangelogRelease,
  listChangelogReleases,
  publishChangelogRelease,
  updateChangelogRelease,
} from '@/lib/changelog/application/changelog'
import { executeChangelogUseCase } from '@/lib/mothership/application/execute-changelog-use-case'
import type { BaseServerTool, ServerToolContext } from '@/lib/mothership/tools/server/base-tool'
import { requireInvocationWorkspace } from '@/lib/mothership/tools/server/workspace-scope'

/**
 * A change Sim records without a chat came from the workspace chat publishing it. An organization
 * chat belongs to no workspace, so it is never linked.
 */
function withChat<T extends { chatId?: string }>(changes: T[], context?: ServerToolContext): T[] {
  const chatId = context?.chatOrganizationId ? undefined : context?.chatId
  return chatId
    ? changes.map((change) => ({ ...change, chatId: change.chatId ?? chatId }))
    : changes
}

const CHANGELOG_READ_ACTIONS = new Set(['list', 'get'])

export const changelogServerTool: BaseServerTool = {
  name: 'changelog',
  contentUse: 'none',
  inputSchema: mothershipChangelogInputSchema,
  writes: (args) => !CHANGELOG_READ_ACTIONS.has(mothershipChangelogInputSchema.parse(args).action),
  async execute(raw, context) {
    const input = mothershipChangelogInputSchema.parse(raw)
    const workspaceId = requireInvocationWorkspace(input, context)
    switch (input.action) {
      case 'list':
        return executeChangelogUseCase(context, listChangelogReleases, {
          workspaceId,
          cursor: input.cursor,
        })
      case 'get':
        return executeChangelogUseCase(context, getChangelogRelease, {
          workspaceId,
          releaseId: input.releaseId,
        })
      case 'publish':
        return executeChangelogUseCase(context, publishChangelogRelease, {
          workspaceId,
          title: input.title,
          body: input.body,
          bump: input.bump,
          bumpReason: input.bumpReason,
          changes: withChat(input.changes, context),
        })
      case 'update':
        return executeChangelogUseCase(context, updateChangelogRelease, {
          workspaceId,
          releaseId: input.releaseId,
          expectedRevision: input.expectedRevision,
          title: input.title,
          bumpReason: input.bumpReason,
          version: input.version,
          changes: input.changes && withChat(input.changes, context),
        })
    }
  },
}
