/**
 * Viewer curation for `blocks get` (18-agent-surface.md B3). The v2 catalog already
 * hides blocks by visibility, allowlist and hosted-key restrictions, but it does not
 * apply a permission group's `deniedTools`; the mothership asks for `curate: "block"`
 * so a partially-denied block is trimmed to the operations this viewer may configure.
 */

import { omit } from '@sim/utils/object'
import { z } from 'zod'
import { mothershipBlockDetailSchema } from '@/lib/api/contracts/mothership-catalog'
import { type V2BlockDetail, v2BlockDetailSchema } from '@/lib/api/contracts/v2/catalog'
import { projectBlockOutputs } from '@/lib/catalog/projection/block-detail'
import { resolveDeniedBlockOperations } from '@/lib/integrations/tool-projection'
import { withModelHints } from '@/lib/mothership/agent-cli/model-hints'
import { withToolBindingHints } from '@/lib/mothership/agent-cli/tool-binding-hints'
import { agentCliFail } from '@/lib/mothership/agent-cli/types'
import type { AgentCliRawResult } from '@/lib/mothership/generated/agent-cli'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import { createModelAccessGate } from '@/lib/permission-groups/model-access'
import { resolveAvailableAgentDefaultModel } from '@/lib/permission-groups/model-access.server'
import { createToolAccessGate } from '@/lib/permission-groups/operation-access'
import { getBlockOutputs } from '@/lib/workflows/blocks/outputs'
import { inputFormatValueSchema } from '@/lib/workflows/input-format-schema'
import { getUserPermissionConfig } from '@/ee/access-control/utils/permission-check'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import {
  resolveDeploymentDefaultModel,
  resolvePiDefaultModel,
} from '@/providers/deployment-default-model'
import { isAutoModel } from '@/providers/models'

export interface CurationViewer {
  workspaceId: string
  userId: string
}

const { $schema: _schemaVersion, ...inputFormatSchema } = z.toJSONSchema(inputFormatValueSchema)

function parseBlockDetail(stdout: string): V2BlockDetail | null {
  try {
    const parsed = v2BlockDetailSchema.safeParse(JSON.parse(stdout))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

async function curatePermittedBlockDetail(
  result: AgentCliRawResult,
  config: PermissionGroupConfig | null
): Promise<AgentCliRawResult> {
  const detail = parseBlockDetail(result.stdout)
  if (!detail) return result
  const deniedTools = config?.deniedTools
  if (!deniedTools?.length) return result
  const isToolAllowed = createToolAccessGate(deniedTools)
  const denied = resolveDeniedBlockOperations(deniedTools, isToolAllowed)
  if (denied.fullyDenied.has(detail.id)) {
    return agentCliFail(`Block "${detail.id}" is not available to you in this workspace.`)
  }
  const deniedOperations = denied.needsProjection.get(detail.id)
  if (!deniedOperations) return result
  const operations = omit(detail.operations, [...deniedOperations])
  const tools = detail.tools.filter((tool) => isToolAllowed(tool.id))
  const inputSchema = detail.inputSchema.map((field) =>
    field.id === 'operation'
      ? { ...field, options: field.options?.filter((option) => !deniedOperations.has(option.id)) }
      : field
  )
  return {
    ...result,
    stdout: JSON.stringify({
      ...detail,
      operations,
      operationIds: detail.operationIds.filter((id) => !deniedOperations.has(id)),
      operationInputSchema: omit(detail.operationInputSchema, [...deniedOperations]),
      inputSchema,
      tools,
      toolIds: detail.toolIds.filter(isToolAllowed),
    }),
  }
}

/** {@link withViewerModelDefault} for a block whose model field draws on the full catalog. */
function viewerCatalogModelDefault(
  blockId: string,
  declaredDefault: string,
  config: PermissionGroupConfig | null
): string {
  const groupDefault = blockId === 'agent' ? resolveAvailableAgentDefaultModel(config) : null
  const startsOnBuiltInDefault =
    declaredDefault === DEFAULT_BLOCK_MODEL || isAutoModel(declaredDefault)
  const fallbackDefault = startsOnBuiltInDefault
    ? resolveDeploymentDefaultModel()
    : DEFAULT_BLOCK_MODEL
  const publishedDefault =
    declaredDefault === DEFAULT_BLOCK_MODEL ? fallbackDefault : declaredDefault
  return (
    groupDefault ??
    (createModelAccessGate(config)(publishedDefault) ? publishedDefault : fallbackDefault)
  )
}

/**
 * The model a new block of this viewer's actually starts on, as block creation decides it
 * (`createBlockFromParams`): the group's Agent default, then the published default unless
 * the group denies it. A field that starts on the built-in default (or on Auto, which only those
 * fields offer) takes the deployment's default for both. Pi, whose narrower model list has its
 * own default, takes the first Pi model the deployment and the group both allow
 * (`resolvePiDefaultModel`), keeping its declared default when there is none.
 */
function withViewerModelDefault(
  detail: V2BlockDetail,
  config: PermissionGroupConfig | null
): V2BlockDetail {
  const field = detail.inputSchema.find((candidate) => candidate.id === 'model')
  if (typeof field?.defaultValue !== 'string') return detail
  const viewerDefault =
    detail.id === 'pi'
      ? (resolvePiDefaultModel(createModelAccessGate(config)) ?? field.defaultValue)
      : viewerCatalogModelDefault(detail.id, field.defaultValue, config)
  if (viewerDefault === field.defaultValue) return detail
  return {
    ...detail,
    inputSchema: detail.inputSchema.map((candidate) =>
      candidate === field ? { ...candidate, defaultValue: viewerDefault } : candidate
    ),
  }
}

/** Static hints follow the existing authorized read and per-viewer operation projection. */
export async function curateBlockDetail(
  result: AgentCliRawResult,
  viewer: CurationViewer
): Promise<AgentCliRawResult> {
  const config = await getUserPermissionConfig(viewer.userId, viewer.workspaceId)
  const permitted = await curatePermittedBlockDetail(result, config)
  if (permitted.exitCode !== 0) return permitted
  const parsed = parseBlockDetail(permitted.stdout)
  if (!parsed) return permitted
  const detail = withViewerModelDefault(parsed, config)
  const hasInputFormat = detail.inputSchema.some((field) => field.type === 'input-format')
  let enriched = withModelHints(
    hasInputFormat
      ? {
          ...detail,
          inputSchema: detail.inputSchema.map((field) =>
            field.type === 'input-format' ? { ...field, valueSchema: inputFormatSchema } : field
          ),
          outputs: projectBlockOutputs(getBlockOutputs(detail.id)),
        }
      : detail
  )
  enriched = withToolBindingHints(enriched)
  if (enriched === parsed) return permitted
  return { ...permitted, stdout: JSON.stringify(mothershipBlockDetailSchema.parse(enriched)) }
}
