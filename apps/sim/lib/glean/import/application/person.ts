import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { type OrganizationInput, requireEnabled } from '@/lib/glean/import/application/inputs'
import { gleanImportOperations } from '@/lib/glean/import/application/operations'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { notSetUp } from '@/lib/glean/import/errors'
import {
  type GleanAgentStep,
  gleanImportKindOf,
  type GleanImportRunTrigger,
} from '@/lib/glean/import/ledger'
import { type GleanItemsQuery, kindsOfItems, listItems } from '@/lib/glean/import/listing'
import { readReport } from '@/lib/glean/import/report'
import { readImport, readLatestRun, startRun } from '@/lib/glean/import/runs'
import { changeSelection, type GleanSelectionChange } from '@/lib/glean/import/selection'
import { effectiveSettings, readSettings } from '@/lib/glean/import/settings'
import { finishStep } from '@/lib/glean/import/steps'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import type { GleanCapabilities } from '@/lib/glean/types'
import {
  areMemberWorkspacesEnabled,
  findMemberWorkspace,
} from '@/lib/workspaces/member-workspaces/find'

/**
 * Which kinds would come over with the sign-in as last seen, and why the others would not. One that
 * is turned off for the person or the organization is not there at all.
 */
async function readableKinds(
  { organizationId, userId }: GleanImportPerson,
  capabilities: GleanCapabilities | null
) {
  const available = await Promise.all(
    gleanImportWiring.kinds.map(async ({ kind, isAvailable }) =>
      (await isAvailable(organizationId, userId)) ? [kind] : []
    )
  )
  return available.flat().map((kind) => {
    const readable = capabilities?.readable[kind]
    return readable && !readable.ok
      ? { kind, readable: false, reason: readable.reason }
      : { kind, readable: true, reason: null }
  })
}

/** Whether the person has what items of a kind become, as {@link readableKinds} decides it. */
async function isKindAvailable(
  { organizationId, userId }: GleanImportPerson,
  kind: string
): Promise<boolean> {
  const kindImport = gleanImportWiring.kinds.find((candidate) => candidate.kind === kind)
  return !kindImport || kindImport.isAvailable(organizationId, userId)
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
      kinds: await readableKinds(context, (row?.capabilities ?? null) as GleanCapabilities | null),
      keepImporting: row?.keepImporting ?? true,
      personalWorkspaceId: workspaceId,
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

interface StartInput extends OrganizationInput {
  action: 'preview' | 'import' | 'retry'
  /** What a retry is for; everything that may do better now, unless given. */
  itemIds?: string[]
}

const TRIGGER_OF = {
  preview: 'preview',
  import: 'manual',
  retry: 'retry',
} as const satisfies Record<StartInput['action'], GleanImportRunTrigger>

export const startGleanImportRun = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.start,
  authorizeResource: requireEnabled,
  async execute({ input: { action, itemIds }, context }: OrganizationUseCaseContext<StartInput>) {
    await requireConnected(context)
    return startRun(context, TRIGGER_OF[action], { itemIds })
  },
  projectAudit: ({ input, result }) =>
    result.started && input.action !== 'preview'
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

export const listGleanImportItems = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.read,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<OrganizationInput & GleanItemsQuery>) {
    if (!(await isKindAvailable(context, gleanImportKindOf(input.section))))
      return { data: [], nextCursorKeys: null }
    return listItems(context, input)
  },
})

export const updateGleanImportSelection = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.updateSelection,
  authorizeResource: requireEnabled,
  async execute({
    input: { change },
    context,
  }: OrganizationUseCaseContext<OrganizationInput & { change: GleanSelectionChange }>) {
    const kinds = new Set<string>([
      ...(change.sections ?? []).map(({ section }) => gleanImportKindOf(section)),
      ...(await kindsOfItems(
        context,
        (change.items ?? []).map(({ id }) => id)
      )),
    ])
    for (const kind of kinds) {
      if (!(await isKindAvailable(context, kind)))
        throw new OrchestrationError('not_found', 'This part of the import is not available to you')
    }
    return changeSelection(context, change)
  },
})

export const getGleanImportReport = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.read,
  authorizeResource: requireEnabled,
  execute: ({ context }: OrganizationUseCaseContext<OrganizationInput>) => readReport(context),
})

export const updateGleanImportItem = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.updateItem,
  authorizeResource: requireEnabled,
  execute: ({
    input,
    context,
  }: OrganizationUseCaseContext<
    OrganizationInput & { itemId: string; completedStep: GleanAgentStep; version: string }
  >) => finishStep(context, input),
})
