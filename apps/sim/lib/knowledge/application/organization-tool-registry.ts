import type { Principal } from '@sim/auth/principal'
import type { z } from 'zod'
import type { ApplicationOperation } from '@/lib/core/application'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import {
  ORGANIZATION_TOOL_CATALOG as catalog,
  type OrganizationToolName,
} from '@/lib/internal/organization-search/catalog'
import { listMyChatHistory } from '@/lib/knowledge/application/chat-history'
import { searchExperts } from '@/lib/knowledge/application/experts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  readOrganizationDocuments,
  searchOrganizationSources,
} from '@/lib/knowledge/application/organization-tools'
import { getPerson, listPeople } from '@/lib/people/application/use-cases'
import { findDirectoryPeople, readDirectoryPerson } from '@/lib/people/directory-lookup'
import { listMyActivity } from '@/lib/sim-search/live/activity'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/** One call of an organization tool, as the surface that took it has authenticated it. */
interface OrganizationToolContext {
  principal: Principal
  organizationId: string
  registry: ResolvedSecretTraceRegistry
  signal: AbortSignal
  request?: OrchestrationRequestContext
  surface: 'mcp' | 'workflow'
  /**
   * Admits the provider reads a call makes beyond its first, before it makes them, on a surface
   * that meters them; rejects by throwing.
   */
  admitReads?: (reads: number) => Promise<void>
}

/** How a tool runs, on its parsed input. */
interface OrganizationToolRun<Schema extends z.ZodType> {
  /** The operation a call performs, for rate limits and activity. */
  operation: ApplicationOperation
  /** The operation a call with this input performs instead, where it depends on the input. */
  operationFor?: (input: z.output<Schema>) => ApplicationOperation
  /** Operations the call counts as, such as each document a batched read reads; one by default. */
  cost?: (input: z.output<Schema>) => number
  execute: (input: z.output<Schema>, context: OrganizationToolContext) => Promise<unknown>
}

/** A tool's run, taking any input: it parses with the catalog schema before it runs. */
export interface OrganizationToolExecution {
  operation: (input: unknown) => ApplicationOperation
  /** The operations a call counts as, or undefined for one. */
  cost: (input: unknown) => number | undefined
  execute: (input: unknown, context: OrganizationToolContext) => Promise<unknown>
}

/** A tool's run over its catalog input schema, which parses every call before it runs. */
function bind<Schema extends z.ZodType>(
  schema: Schema,
  run: OrganizationToolRun<Schema>
): OrganizationToolExecution {
  const parsed = (input: unknown) => schema.safeParse(input)
  return {
    operation: (input) => {
      const result = run.operationFor && parsed(input)
      return result?.success && run.operationFor ? run.operationFor(result.data) : run.operation
    },
    cost: (input) => {
      const result = run.cost && parsed(input)
      return result?.success && run.cost ? run.cost(result.data) : undefined
    },
    execute: (input, context) => run.execute(schema.parse(input), context),
  }
}

/**
 * Each organization tool's execution, beside its catalog entry: the Search MCP server registers
 * one tool per entry and the workflow block runs one per operation, each through the same use
 * case, so a tool returns the same result on every surface.
 */
export const ORGANIZATION_TOOLS: Record<OrganizationToolName, OrganizationToolExecution> = {
  search: bind(catalog.search.inputSchema, {
    operation: knowledgeOperations.search,
    execute: (input, context) => searchOrganizationSources({ ...context, input }),
  }),
  read_document: bind(catalog.read_document.inputSchema, {
    operation: knowledgeOperations.readDocument,
    /** Each document a batched read reads counts against the rate limit. */
    cost: (input) => (input.documentIds ? new Set(input.documentIds).size : 1),
    execute: (input, context) => readOrganizationDocuments({ ...context, input }),
  }),
  search_people: bind(catalog.search_people.inputSchema, {
    operation: listPeople.operation,
    operationFor: (input) => (input.personId ? getPerson.operation : listPeople.operation),
    execute: ({ personId, ...filters }, { principal, organizationId, request }) => {
      const scope = { principal, organizationId, request }
      return personId
        ? readDirectoryPerson({ ...scope, personId })
        : findDirectoryPeople({ ...scope, ...filters })
    },
  }),
  list_my_chat_history: bind(catalog.list_my_chat_history.inputSchema, {
    operation: listMyChatHistory.operation,
    execute: (input, { principal, organizationId }) =>
      listMyChatHistory.execute({ principal, input: { ...input, organizationId } }),
  }),
  search_experts: bind(catalog.search_experts.inputSchema, {
    operation: knowledgeOperations.search,
    execute: (input, context) =>
      searchExperts.execute({
        principal: context.principal,
        input: {
          ...input,
          organizationId: context.organizationId,
          surface: context.surface,
          resultSecretRegistry: context.registry,
          signal: context.signal,
          admitReads: context.admitReads,
        },
        request: context.request,
      }),
  }),
  list_my_activity: bind(catalog.list_my_activity.inputSchema, {
    operation: knowledgeOperations.listActivity,
    execute: (input, context) =>
      listMyActivity.execute({
        principal: context.principal,
        input: {
          ...input,
          organizationId: context.organizationId,
          resultSecretRegistry: context.registry,
          signal: context.signal,
          admitReads: context.admitReads,
        },
        request: context.request,
      }),
  }),
}
