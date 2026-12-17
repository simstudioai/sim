import type { Principal } from '@sim/auth/principal'
import type { z } from 'zod'
import type { ApplicationOperation } from '@/lib/core/application'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import {
  ORGANIZATION_TOOL_CATALOG as catalog,
  type OrganizationToolName,
} from '@/lib/internal/organization-search/catalog'
import { withApiKeyCallAudit } from '@/lib/knowledge/application/api-key-audit'
import { listMyChatHistory } from '@/lib/knowledge/application/chat-history'
import { searchExperts } from '@/lib/knowledge/application/experts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  organizationToolActivitySurface,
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
  operation: OrganizationOperation
  /** The operation a call with this input performs instead, where it depends on the input. */
  operationFor?: (input: z.output<Schema>) => OrganizationOperation
  /** Operations the call counts as, such as each document a batched read reads; one by default. */
  cost?: (input: z.output<Schema>) => number
  execute: (input: z.output<Schema>, context: OrganizationToolContext) => Promise<unknown>
}

/**
 * One call of a tool, its input parsed once with the catalog schema: the operation and cost it
 * counts as, and its run. Input that does not parse carries its error, counts as the tool's
 * default operation once, and fails when run.
 */
interface PreparedOrganizationToolCall {
  /** The parsed input, or the raw input when it did not parse. */
  input: unknown
  error?: z.ZodError
  operation: ApplicationOperation
  /** The operations the call counts as, or undefined for one. */
  cost?: number
  /** Runs the call and presents its result, which fails the call if the surface cannot return it. */
  run: <T>(context: OrganizationToolContext, present: (result: unknown) => T) => Promise<T>
}

/** A tool's execution: it prepares each call from any input. */
export interface OrganizationToolExecution {
  /** The operation a caller must be admitted to for the tool to be offered. */
  operation: ApplicationOperation
  prepare: (input: unknown) => PreparedOrganizationToolCall
}

/** A tool's execution over its catalog input schema. */
function bind<Schema extends z.ZodType>(
  name: OrganizationToolName,
  schema: Schema,
  run: OrganizationToolRun<Schema>
): OrganizationToolExecution {
  return {
    operation: run.operation,
    prepare: (raw) => {
      const parsed = schema.safeParse(raw)
      if (!parsed.success)
        return {
          input: raw,
          error: parsed.error,
          operation: run.operation,
          run: async () => {
            throw parsed.error
          },
        }
      const input = parsed.data
      const operation = run.operationFor ? run.operationFor(input) : run.operation
      return {
        input,
        operation,
        cost: run.cost?.(input),
        run: (context, present) =>
          withApiKeyCallAudit({ ...context, operation, tool: name }, async () =>
            present(await run.execute(input, context))
          ),
      }
    },
  }
}

/**
 * Each organization tool's execution, beside its catalog entry: the Search MCP server registers
 * one tool per entry and the workflow block runs one per operation, each through the same use
 * case, so a tool returns the same result on every surface.
 */
export const ORGANIZATION_TOOLS: Record<OrganizationToolName, OrganizationToolExecution> = {
  search: bind('search', catalog.search.inputSchema, {
    operation: knowledgeOperations.search.organizationOperation,
    execute: (input, context) => searchOrganizationSources({ ...context, input }),
  }),
  read_document: bind('read_document', catalog.read_document.inputSchema, {
    operation: knowledgeOperations.readDocument.organizationOperation,
    /** Each document a batched read reads counts against the rate limit. */
    cost: (input) => (input.documentIds ? new Set(input.documentIds).size : 1),
    execute: (input, context) => readOrganizationDocuments({ ...context, input }),
  }),
  search_people: bind('search_people', catalog.search_people.inputSchema, {
    operation: listPeople.operation,
    operationFor: (input) => (input.personId ? getPerson.operation : listPeople.operation),
    execute: ({ personId, ...filters }, { principal, organizationId, request }) => {
      const scope = { principal, organizationId, request }
      return personId
        ? readDirectoryPerson({ ...scope, personId })
        : findDirectoryPeople({ ...scope, ...filters })
    },
  }),
  list_my_chat_history: bind('list_my_chat_history', catalog.list_my_chat_history.inputSchema, {
    operation: listMyChatHistory.operation,
    execute: (input, { principal, organizationId }) =>
      listMyChatHistory.execute({ principal, input: { ...input, organizationId } }),
  }),
  search_experts: bind('search_experts', catalog.search_experts.inputSchema, {
    operation: knowledgeOperations.search.organizationOperation,
    execute: (input, context) =>
      searchExperts.execute({
        principal: context.principal,
        input: {
          ...input,
          organizationId: context.organizationId,
          surface: context.surface,
          activitySurface: organizationToolActivitySurface(context.surface),
          resultSecretRegistry: context.registry,
          signal: context.signal,
          admitReads: context.admitReads,
        },
        request: context.request,
      }),
  }),
  list_my_activity: bind('list_my_activity', catalog.list_my_activity.inputSchema, {
    operation: knowledgeOperations.listActivity.organizationOperation,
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
