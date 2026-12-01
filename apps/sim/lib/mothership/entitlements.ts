import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { readChangelogAvailability } from '@/lib/changelog/application/availability'
import { isChangelogEnabled } from '@/lib/changelog/feature-flag'
import { readDashboardAvailability } from '@/lib/dashboards/application/availability'
import { isDashboardsEnabled } from '@/lib/dashboards/feature-flag'
import { ENTITLEMENTS, type Entitlement } from '@/lib/mothership/generated/protocol'
import { canLookUpPeople } from '@/lib/people/directory-lookup'
import { isMyActivityEnabled } from '@/lib/sim-search/live/activity'
import { readWorkflowTestAvailability } from '@/lib/workflow-tests/application/availability'
import { isWorkflowTestsEnabled } from '@/lib/workflow-tests/feature-flag'
import { readWorkflowCodeAvailability } from '@/lib/workflows/application/code-availability'
import { isWorkflowCodeEnabled } from '@/lib/workflows/code/feature-flag'

/** The owner of one chat turn: exactly one of a workspace or an organization. */
export interface EntitlementOwner {
  principal?: Principal
  workspaceId?: string
  organizationId?: string
  /** An Assistant turn, granted only the entitlements with an `assistant` evaluator. */
  assistant?: boolean
}

interface WorkspaceOwner {
  principal: Principal
  workspaceId: string
}

interface OrganizationOwner {
  principal?: Principal
  organizationId: string
}

/**
 * Each entitlement declares the chat scopes it exists in; a scope it does not declare is never
 * granted. An organization chat in Build or Plan works in the organization's workspaces, so a
 * workspace capability exists there whenever the organization has it rolled out. The operation
 * behind it still checks the workspace it runs against. An Assistant turn in an organization
 * chat is a scope of its own: only `assistant` evaluators are asked there.
 */
interface EntitlementEvaluator {
  workspace?: (owner: WorkspaceOwner) => Promise<boolean>
  organization?: (owner: OrganizationOwner) => Promise<boolean>
  assistant?: (owner: OrganizationOwner) => Promise<boolean>
}

/**
 * Entitlements are gated capabilities sent to Mothership as the chat payload's
 * `entitlements` list. The worker hides the matching commands, skills and prompt
 * sections when one is absent, so an organization without the feature never hears of it.
 *
 * Adding an entitlement:
 * 1. Worker: add the name to `ENTITLEMENTS` in `packages/contracts/src/protocol.ts`, run
 *    `bun run contracts:sync`, then declare it on the gated surfaces (`entitlement` on a
 *    command spec, `entitlement:` frontmatter on a skill, or an `entitled()` prompt section).
 * 2. Here: add an evaluator for each scope it exists in. Every payload site picks it up
 *    through `buildCopilotRequestPayload`.
 * 3. Keep enforcement in Sim. The payload is forgeable, so the operation behind the gated
 *    surface must re-check the same predicate when it runs.
 */
const EVALUATORS: Record<Entitlement, EntitlementEvaluator> = {
  [ENTITLEMENTS.dashboards]: {
    workspace: ({ principal, workspaceId }) =>
      readDashboardAvailability.execute({ principal, input: { workspaceId } }),
    organization: ({ organizationId }) => isDashboardsEnabled(organizationId),
  },
  [ENTITLEMENTS.tests]: {
    workspace: ({ principal, workspaceId }) =>
      readWorkflowTestAvailability.execute({ principal, input: { workspaceId } }),
    organization: ({ organizationId }) => isWorkflowTestsEnabled(organizationId),
  },
  [ENTITLEMENTS.changelog]: {
    workspace: ({ principal, workspaceId }) =>
      readChangelogAvailability.execute({ principal, input: { workspaceId } }),
    organization: ({ organizationId }) => isChangelogEnabled(organizationId),
  },
  /** The `workflows source` and `workspaces source` commands; their use cases re-check it. */
  [ENTITLEMENTS.workflowCode]: {
    workspace: ({ principal, workspaceId }) =>
      readWorkflowCodeAvailability.execute({ principal, input: { workspaceId } }),
    organization: ({ principal, organizationId }) =>
      isWorkflowCodeEnabled({
        orgId: organizationId,
        userId: principal ? resolvePrincipalSubjectUserId(principal) : undefined,
      }),
  },
  /** The organization Assistant's `search_people`; the People use cases re-check it. */
  [ENTITLEMENTS.people]: {
    assistant: ({ principal, organizationId }) =>
      principal ? canLookUpPeople(principal, organizationId) : Promise.resolve(false),
  },
  /** `list_my_activity` in organization chats; its use case re-checks the flag. */
  [ENTITLEMENTS.myActivity]: {
    assistant: ({ organizationId }) => isMyActivityEnabled(organizationId),
    organization: ({ organizationId }) => isMyActivityEnabled(organizationId),
  },
}

function evaluate(evaluator: EntitlementEvaluator, owner: EntitlementOwner): Promise<boolean> {
  const { principal, workspaceId, organizationId, assistant } = owner
  if (workspaceId && organizationId) {
    throw new Error('Entitlement owner must be a workspace or an organization, not both')
  }
  if (assistant) {
    return organizationId && evaluator.assistant
      ? evaluator.assistant({ principal, organizationId })
      : Promise.resolve(false)
  }
  if (organizationId) {
    return evaluator.organization?.({ principal, organizationId }) ?? Promise.resolve(false)
  }
  if (workspaceId && principal) {
    return evaluator.workspace?.({ principal, workspaceId }) ?? Promise.resolve(false)
  }
  return Promise.resolve(false)
}

/** The entitlements Sim grants a turn's owner, evaluated fresh for every turn. */
export async function computeEntitlements(owner: EntitlementOwner): Promise<Entitlement[]> {
  const names = Object.values(ENTITLEMENTS)
  const granted = await Promise.all(names.map((name) => evaluate(EVALUATORS[name], owner)))
  return names.filter((_, index) => granted[index])
}
