import { createLogger } from '@sim/logger'
import { z } from 'zod'
import { listMyActivityInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import { getValidationErrorMessage } from '@/lib/api/server/validation'
import { logFailureOnce } from '@/lib/core/errors/failure-log'
import { activityCitationId } from '@/lib/knowledge/search/citation'
import {
  executeCopilotOrganizationKnowledgeUseCase,
  messageForCopilotKnowledgeError,
} from '@/lib/mothership/application/execute-knowledge-use-case'
import type { BaseServerTool, ServerToolContext } from '@/lib/mothership/tools/server/base-tool'
import { attributeKnowledgeFailure } from '@/lib/mothership/tools/server/knowledge/failure'

const logger = createLogger('ListMyActivityTool')

/**
 * `list_my_activity` for the organization Assistant: the same use case and result as the Search
 * MCP tool of that name, with a citation ID on each entry.
 */
export const listMyActivityServerTool: BaseServerTool = {
  name: 'list_my_activity',
  inputSchema: listMyActivityInputSchema,
  async execute(raw, context?: ServerToolContext) {
    if (!context?.organizationId)
      return {
        success: false,
        message: 'Your activity is available only in organization conversations.',
      }
    try {
      const input = listMyActivityInputSchema.parse(raw)
      const registry = context.resolvedSecretTraceRegistry
      if (!registry) throw new Error('Knowledge result provenance is unavailable')
      const { listMyActivity } = await import('@/ee/sim-search/live/activity')
      const data = await executeCopilotOrganizationKnowledgeUseCase(context, listMyActivity, {
        ...input,
        organizationId: context.organizationId,
        resultSecretRegistry: registry,
        signal: context.abortSignal,
      })
      const unconnected = data.sources.filter(
        (source) => source.status === 'not_connected' || source.status === 'reconnect'
      )
      return {
        success: true,
        message: [
          `Listed ${data.items.length} activity entries, newest first.`,
          data.nextCursor ? 'More remain: call again with nextCursor and the same arguments.' : '',
          unconnected.length
            ? `Not read: ${unconnected.map((source) => source.source).join(', ')}. Offer to connect each with oauth_get_auth_link using its connect.providerId.`
            : '',
          'Cite entries with a non-null citationUrl as <source>{"id":"<citationId>"}</source>.',
        ]
          .filter(Boolean)
          .join(' '),
        data: {
          ...data,
          items: data.items.map((item) => ({
            ...item,
            citationId: activityCitationId(item.documentId, item.citationUrl),
          })),
        },
      }
    } catch (error) {
      if (error instanceof z.ZodError)
        return {
          success: false,
          message: getValidationErrorMessage(error, 'Invalid activity arguments'),
        }
      logFailureOnce(logger, 'Activity listing failed', attributeKnowledgeFailure(error), {
        metadata: { error },
      })
      return { success: false, message: messageForCopilotKnowledgeError(error) }
    }
  },
}
