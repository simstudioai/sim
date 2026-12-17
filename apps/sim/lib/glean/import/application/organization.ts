import { AuditAction, AuditResourceType } from '@sim/audit'
import type { CursorKey } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { type OrganizationInput, requireEnabled } from '@/lib/glean/import/application/inputs'
import { gleanImportOperations } from '@/lib/glean/import/application/operations'
import { requireConnected } from '@/lib/glean/import/application/person'
import type { GleanImportActor } from '@/lib/glean/import/conditions'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { listLinkResults, listLinksToAdd } from '@/lib/glean/import/links/organization'
import { readOrganizationImport, readStarter } from '@/lib/glean/import/organization'
import { startRun } from '@/lib/glean/import/runs'
import type { GleanItemTick } from '@/lib/glean/import/ticking'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { requireSimLinksEnabled } from '@/lib/sim-links/feature-flag'

/** The organization's own import, which each of its admins runs with their own sign-in. */
const forOrganization = ({ organizationId, userId }: GleanImportPerson): GleanImportActor => ({
  organizationId,
  userId,
  scope: 'organization',
})

interface PageInput extends OrganizationInput {
  cursorKeys?: CursorKey[]
  limit?: number
}

export const getGleanOrganizationImport = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.readOrganization,
  authorizeResource: requireEnabled,
  execute: ({ context }: OrganizationUseCaseContext<OrganizationInput>) =>
    readOrganizationImport(forOrganization(context)),
})

export const listGleanOrganizationItems = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.readOrganization,
  authorizeResource: requireEnabled,
  execute: ({ input: { cursorKeys, limit }, context }: OrganizationUseCaseContext<PageInput>) =>
    listLinksToAdd(forOrganization(context), { cursorKeys, limit }),
})

export const listGleanOrganizationResults = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.readOrganization,
  authorizeResource: requireEnabled,
  execute: ({ input: { cursorKeys, limit }, context }: OrganizationUseCaseContext<PageInput>) =>
    listLinkResults(forOrganization(context), { cursorKeys, limit }),
})

type StartInput = OrganizationInput &
  ({ action: 'preview' } | { action: 'import'; listingRunId: string; items?: GleanItemTick[] })

/**
 * Looks through Glean for what there is to add, or adds what is ticked in a listing once these ticks
 * have changed, if it is still the latest.
 */
export const startGleanOrganizationRun = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.startOrganization,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<StartInput>) {
    await requireSimLinksEnabled(context.organizationId)
    await requireConnected(context)
    const actor = forOrganization(context)
    const { run, started } =
      input.action === 'preview'
        ? await startRun(actor, 'preview')
        : await startRun(actor, 'manual', { listingRunId: input.listingRunId, items: input.items })
    // The run may be one that another admin started.
    return { run, started, startedBy: await readStarter(run) }
  },
  projectAudit: ({ input, result }) =>
    input.action === 'import'
      ? {
          action: AuditAction.GLEAN_IMPORT_STARTED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: input.organizationId,
          description: "Started importing the organization's content from Glean",
          metadata: { runId: result.run.id, trigger: result.run.trigger, scope: 'organization' },
        }
      : [],
  afterSuccess: ({ result }) => (result.started ? dispatchRun(result.run.id) : undefined),
})
