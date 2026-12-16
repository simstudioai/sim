import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { sourceImportRun } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { type OrganizationInput, requireEnabled } from '@/lib/glean/import/application/inputs'
import { gleanImportOperations } from '@/lib/glean/import/application/operations'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { notSetUp } from '@/lib/glean/import/errors'
import type { GleanAgentStep } from '@/lib/glean/import/ledger'
import { type GleanItemsQuery, listItems } from '@/lib/glean/import/listing'
import { readReport } from '@/lib/glean/import/report'
import { readImport, readLatestRun, startRun } from '@/lib/glean/import/runs'
import { changeSelection, type GleanSelectionChange } from '@/lib/glean/import/selection'
import { effectiveSettings, readSettings } from '@/lib/glean/import/settings'
import { finishStep } from '@/lib/glean/import/steps'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { GLEAN_ITEM_KINDS, type GleanCapabilities } from '@/lib/glean/types'
import {
  areMemberWorkspacesEnabled,
  findMemberWorkspace,
} from '@/lib/workspaces/member-workspaces/find'

const NOT_HERE = 'Not available to import'

/**
 * Which kinds would come over with the sign-in as last seen, and why the others would not. One that
 * is turned off for the organization is not there at all.
 */
async function readableKinds(organizationId: string, capabilities: GleanCapabilities | null) {
  const kinds = await Promise.all(
    gleanImportWiring.kinds.map(
      async ({ kind, isAvailable }) => [kind, await isAvailable(organizationId)] as const
    )
  )
  const importable = new Map(kinds)
  return GLEAN_ITEM_KINDS.filter((kind) => importable.get(kind) !== false).map((kind) => {
    if (!importable.has(kind)) return { kind, readable: false, reason: NOT_HERE }
    const readable = capabilities?.readable[kind]
    return readable && !readable.ok
      ? { kind, readable: false, reason: readable.why }
      : { kind, readable: true, reason: null }
  })
}

/** Where a person's import stands, for the page they start it from. */
export const getGleanImport = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.read,
  authorizeResource: requireEnabled,
  async execute({ context }: OrganizationUseCaseContext<OrganizationInput>) {
    const { source } = gleanImportWiring
    const [connection, settings, row, workspaceId, personalWorkspacesEnabled] = await Promise.all([
      source.connection(context),
      readSettings(context.organizationId),
      readImport(context),
      findMemberWorkspace(context),
      areMemberWorkspacesEnabled(context.organizationId),
    ])
    return {
      ...effectiveSettings(settings),
      connection,
      kinds: await readableKinds(
        context.organizationId,
        (row?.capabilities ?? null) as GleanCapabilities | null
      ),
      keepImporting: row?.keepImporting ?? true,
      hasPersonalWorkspace: workspaceId !== null,
      personalWorkspacesEnabled,
      latestRun: row && (await readLatestRun(row.id)),
      firstImportedAt: row?.firstImportedAt ?? null,
    }
  },
})

/** Nothing starts for someone whose Glean could not be read anyway. */
export async function requireConnected(person: GleanImportPerson): Promise<void> {
  const connection = await gleanImportWiring.source.connection(person)
  if (connection === 'connected') return
  if (connection === 'not_registered') throw notSetUp()
  throw new OrchestrationError('conflict', 'Connect your Glean account first')
}

export const previewGleanImport = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.start,
  authorizeResource: requireEnabled,
  async execute({ context }: OrganizationUseCaseContext<OrganizationInput>) {
    await requireConnected(context)
    return startRun(context, 'preview')
  },
  afterSuccess: ({ result }) => (result.started ? dispatchRun(result.run.id) : undefined),
})

interface StartInput extends OrganizationInput {
  action: 'import' | 'retry'
  itemIds?: string[]
}

export const startGleanImport = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.start,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<StartInput>) {
    await requireConnected(context)
    return input.action === 'retry'
      ? startRun(context, 'retry', { itemIds: input.itemIds })
      : startRun(context, 'manual')
  },
  projectAudit: ({ input, result }) =>
    result.started
      ? {
          action: AuditAction.GLEAN_IMPORT_STARTED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: input.organizationId,
          description: 'Started importing their content from Glean',
          metadata: { runId: result.run.id, trigger: result.run.trigger },
        }
      : [],
  afterSuccess: ({ result }) => (result.started ? dispatchRun(result.run.id) : undefined),
})

export const getGleanImportRun = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.read,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<OrganizationInput & { runId: string }>) {
    const own = await readImport(context)
    const [run] = own
      ? await db
          .select()
          .from(sourceImportRun)
          .where(and(eq(sourceImportRun.id, input.runId), eq(sourceImportRun.importId, own.id)))
      : []
    if (!run) throw new OrchestrationError('not_found', 'Import not found')
    return { run }
  },
})

export const listGleanImportItems = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.read,
  authorizeResource: requireEnabled,
  execute: ({ input, context }: OrganizationUseCaseContext<OrganizationInput & GleanItemsQuery>) =>
    listItems(context, input),
})

export const selectGleanImportItems = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.select,
  authorizeResource: requireEnabled,
  execute: ({
    input,
    context,
  }: OrganizationUseCaseContext<OrganizationInput & { change: GleanSelectionChange }>) =>
    changeSelection(context, input.change),
})

export const getGleanImportReport = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.read,
  authorizeResource: requireEnabled,
  execute: ({ context }: OrganizationUseCaseContext<OrganizationInput>) => readReport(context),
})

export const finishGleanImportStep = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.finishStep,
  authorizeResource: requireEnabled,
  execute: ({
    input,
    context,
  }: OrganizationUseCaseContext<
    OrganizationInput & { itemId: string; step: GleanAgentStep; version: string }
  >) => finishStep(context, input),
})
