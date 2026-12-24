import { createLogger } from '@sim/logger'
import { filterUndefined, isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import { searchExpertsInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import { getValidationErrorMessage } from '@/lib/api/server/validation'
import { logFailureOnce } from '@/lib/core/errors/failure-log'
import {
  expertReportingLineHint,
  ORGANIZATION_TOOL_CATALOG,
} from '@/lib/internal/organization-search/catalog'
import { activityCitationId } from '@/lib/knowledge/search/citation'
import {
  executeCopilotOrganizationKnowledgeUseCase,
  messageForCopilotKnowledgeError,
} from '@/lib/mothership/application/execute-knowledge-use-case'
import type { BaseServerTool, ServerToolContext } from '@/lib/mothership/tools/server/base-tool'
import { attributeKnowledgeFailure } from '@/lib/mothership/tools/server/knowledge/failure'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'

const logger = createLogger('SearchExpertsTool')

/**
 * `search_experts` for the organization Assistant: the same use case and result as the Search MCP
 * tool of that name, under the turn's Search delegation, with a citation ID on each evidence item.
 */
export const searchExpertsServerTool: BaseServerTool = {
  name: 'search_experts',
  inputSchema: searchExpertsInputSchema,
  async execute(raw, context?: ServerToolContext) {
    if (!context?.organizationId)
      return {
        success: false,
        message: 'Expert search is available only in organization conversations.',
      }
    try {
      const registry = context.resolvedSecretTraceRegistry
      if (!registry) throw new Error('Knowledge result provenance is unavailable')
      const parsed = searchExpertsInputSchema.parse(raw)
      /** Every argument a secret could fill is projected; one a secret filled no longer parses and is refused. */
      const fillable = Object.fromEntries(
        ORGANIZATION_TOOL_CATALOG.search_experts.modelInputPaths.map((path) => [path, parsed[path]])
      )
      const projected = projectResolvedSecretModelContent(fillable, registry)
      const input =
        projected.safe && isRecordLike(projected.value)
          ? searchExpertsInputSchema.safeParse({ ...parsed, ...filterUndefined(projected.value) })
          : undefined
      if (!input?.success)
        return {
          success: false,
          message: 'Expert search arguments contain protected content. Rephrase them.',
        }
      const { searchExperts } = await import('@/ee/sim-search/application/experts')
      const data = await executeCopilotOrganizationKnowledgeUseCase(context, searchExperts, {
        ...input.data,
        organizationId: context.organizationId,
        surface: 'copilot',
        activitySurface: context.memberActivitySurface,
        resultSecretRegistry: registry,
        signal: context.abortSignal,
      })
      const cited = <T extends { evidence: { documentId: string; citationUrl: string | null }[] }>(
        person: T
      ) => ({
        ...person,
        evidence: person.evidence.map((item) => ({
          ...item,
          citationId: activityCitationId(item.documentId, item.citationUrl),
        })),
      })
      const reconnect = data.sources.filter((source) => source.status === 'reconnect')
      return {
        success: true,
        message: [
          `Found ${data.experts.length} experts in the directory, highest score first.`,
          data.experts.length ? expertReportingLineHint('search_people') : '',
          data.otherContributors?.length
            ? `otherContributors lists ${data.otherContributors.length} more people the sources name who are not matched to the directory.`
            : '',
          reconnect.length
            ? `Not read: ${reconnect.map((source) => source.source).join(', ')}. Offer to reconnect each with oauth_get_auth_link using its connect.providerId.`
            : '',
          'Cite evidence with a non-null citationUrl as <source>{"id":"<citationId>"}</source>.',
        ]
          .filter(Boolean)
          .join(' '),
        data: {
          ...data,
          experts: data.experts.map(cited),
          ...(data.otherContributors
            ? { otherContributors: data.otherContributors.map(cited) }
            : {}),
        },
      }
    } catch (error) {
      if (error instanceof z.ZodError)
        return {
          success: false,
          message: getValidationErrorMessage(error, 'Invalid expert search arguments'),
        }
      logFailureOnce(logger, 'Expert search failed', attributeKnowledgeFailure(error), {
        metadata: { error },
      })
      return { success: false, message: messageForCopilotKnowledgeError(error) }
    }
  },
}
