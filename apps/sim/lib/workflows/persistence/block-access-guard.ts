import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { isBlockTypeAccessControlExempt } from '@/lib/permission-groups/block-access'
import { isCapabilityRefused } from '@/lib/permission-groups/capability-assertions'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import { noteExemptionUse } from '@/lib/permission-groups/exemption-use.server'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  resolveAccessControlBlockType,
  toAccessControlAllowlist,
} from '@/lib/permission-groups/integration-allowlist'
import { BlockType } from '@/executor/constants'

/**
 * Loop and parallel are canvas containers rather than registry blocks, so they
 * resolve to no integration and an allowlist naming every permitted integration
 * would still withhold them. The editing operations skip them for the same
 * reason, and the two paths must agree or a graph the editor accepts would be
 * refused when it is written back.
 */
const CONTAINER_BLOCK_TYPES: ReadonlySet<string> = new Set([BlockType.LOOP, BlockType.PARALLEL])

/**
 * The first block type in `blocks` that the workspace's permission group withholds,
 * or `null` when every one of them is permitted. `userId` is the person writing, whose grants
 * count when `grants` says so, or `null` for a writer with no person, such as an API key.
 *
 * `allowedIntegrations` is checked when a block is added through the editing
 * operations, but a whole-graph write does not go through that path: the caller
 * hands over the finished blocks, naming whatever types it likes. Validating at
 * persist time is what makes the allowlist a property of what is *stored*
 * rather than of one authoring route — otherwise a withheld integration lands
 * in the workspace and is caught only by the executor refusing it mid-run,
 * after the workflow has been saved, shared, and possibly deployed.
 *
 * Only the allowlist, deliberately — not the editor's `isBlockTypeAllowed`,
 * which also refuses blocks hidden from the current viewer. Those two questions
 * differ on a whole-graph write: refusing to *add* a preview block a viewer
 * cannot see is right, while refusing to *store* a graph that already contains
 * one would reject an export taken before the block was gated, and would make a
 * save fail for a reason no permission group set.
 */
export async function findWithheldBlockType(params: {
  userId: string | null
  grants: boolean
  workspaceId: string
  blocks: Iterable<{ type?: string }>
}): Promise<string | null> {
  const { config, lifted } = await resolvePermissionGroupAccess(
    params.userId,
    params.workspaceId,
    undefined,
    { grants: params.grants }
  )
  for (const withheld of withheldBlockTypes(config, params.blocks)) return withheld

  if (lifted)
    for (const passed of withheldBlockTypes(lifted.config, params.blocks))
      noteExemptionUse({
        group: lifted,
        restriction: `integration:${resolveAccessControlBlockType(passed).toLowerCase()}`,
      })
  return null
}

/** The type of each block the config's integration allowlist does not name. */
function* withheldBlockTypes(
  config: PermissionGroupConfig | null,
  blocks: Iterable<{ type?: string }>
): Generator<string> {
  const allowed = toAccessControlAllowlist(config?.allowedIntegrations ?? null)

  /**
   * Hoisted out of the loop: an unrestricted group is the common case, and every
   * workflow save in every ungoverned workspace would otherwise pay two registry
   * lookups per block to reach the same answer.
   */
  if (allowed === null) return

  for (const block of blocks) {
    const blockType = block.type
    if (!blockType || CONTAINER_BLOCK_TYPES.has(blockType)) continue
    if (isBlockTypeAccessControlExempt(blockType)) continue
    if (!allowed.has(resolveAccessControlBlockType(blockType).toLowerCase())) yield blockType
  }
}

/** The refusal text every persist path renders for a withheld block type. */
export function withheldBlockTypeMessage(blockType: string): string {
  return `Block type "${blockType}" is not allowed by your organization's permission group`
}

/**
 * Who a normalized-state write is performed *as*, for permission-group purposes.
 *
 * Both fields are required at every call site, and `null` is spelled out rather
 * than omitted, for the reason `capability` is required on
 * `defineWorkspaceOperation`: an absent declaration cannot be told apart from an
 * unreviewed one. The guard used to sit at individual doors, and the two that
 * never grew one — `PUT /api/v2/workflows/{id}/state` and the Copilot
 * materialize-import — were exactly the doors nobody remembered to add it to.
 *
 * `workspaceId` is `null` when the write is not an authoring action: an
 * executor run persisting its own graph, a workspace fork copying rows, or
 * workspace creation seeding a starter workflow. No group governs those, because
 * the writer is the platform. `subjectUserId` is `null` for an authoring writer
 * with no person, such as a workspace API key, held to the workspace's group
 * and grants.
 */
export interface WorkflowPersistGovernance {
  /** Canonical workspace whose permission group governs the write, or `null` when none does. */
  workspaceId: string | null
  /** The human this write is performed as, or `null` when no human acts. */
  subjectUserId: string | null
  /** Whether that human is the person acting, so their access grants count. */
  subjectHoldsGrants: boolean
}

/**
 * Refuses a normalized-state write carrying a block type the writer's permission
 * group withholds.
 *
 * Lives on the shared persistence primitive rather than at each door so a new
 * caller inherits the check instead of having to remember it. A `null` workspace
 * no-ops: the platform is writing, and no group governs it.
 *
 * Throws {@link ForbiddenOperationError} rather than returning a union, matching the
 * rest of the persistence layer: `statusForOrchestrationError` renders
 * `forbidden` as the 403 the pre-consolidation doors returned, and
 * `messageForOrchestrationError` passes this message through unchanged, so the
 * message a caller sees is the one it rendered itself, now with its cause named.
 */
export async function assertNoWithheldBlockType(
  governance: WorkflowPersistGovernance,
  blocks: Iterable<{ type?: string }>
): Promise<void> {
  const { workspaceId, subjectUserId } = governance
  if (!workspaceId) return

  const withheldBlockType = await findWithheldBlockType({
    userId: subjectUserId,
    grants: governance.subjectHoldsGrants,
    workspaceId,
    blocks,
  })
  if (withheldBlockType) {
    throw new ForbiddenOperationError(
      'INTEGRATION_NOT_ALLOWED',
      withheldBlockTypeMessage(withheldBlockType)
    )
  }
}

/**
 * Whether the writer's group withholds `custom_tools.use`, so a graph write may not add to or
 * change the workspace custom tool library. Saves and imports copy a graph's inline tools into
 * the library, and an inline tool naming an existing tool's id overwrites its code.
 *
 * permission-group-enforced: custom_tools.use — graph writes add library tools off the funnel
 */
export async function isCustomToolLibraryWithheld(
  governance: WorkflowPersistGovernance
): Promise<boolean> {
  const { workspaceId, subjectUserId } = governance
  if (!workspaceId) return false
  return isCapabilityRefused(
    'custom_tools.use',
    await resolvePermissionGroupAccess(subjectUserId, workspaceId, undefined, {
      grants: governance.subjectHoldsGrants,
    })
  )
}
