/**
 * Viewer curation for `blocks get` (18-agent-surface.md B3). The v2 catalog already
 * hides blocks by visibility, allowlist and hosted-key restrictions, but it does not
 * apply a permission group's `deniedTools`; the mothership asks for `curate: "block"`
 * so a partially-denied block is trimmed to the operations this viewer may configure.
 */

import { omit } from '@sim/utils/object'
import { z } from 'zod'
import {
  type MothershipBlockDetail,
  mothershipBlockDetailSchema,
} from '@/lib/api/contracts/mothership-catalog'
import { type V2BlockDetail, v2BlockDetailSchema } from '@/lib/api/contracts/v2/catalog'
import { projectBlockOutputs } from '@/lib/catalog/projection/block-detail'
import { isOperationGate } from '@/lib/catalog/projection/subblock'
import { resolveDeniedBlockOperations } from '@/lib/integrations/tool-projection'
import { withModelHints } from '@/lib/mothership/agent-cli/model-hints'
import { withToolBindingHints } from '@/lib/mothership/agent-cli/tool-binding-hints'
import { agentCliFail } from '@/lib/mothership/agent-cli/types'
import type { AgentCliRawResult } from '@/lib/mothership/generated/agent-cli'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import { turnSubject } from '@/lib/permission-groups/governed-subject'
import { createModelAccessGate } from '@/lib/permission-groups/model-access'
import { resolveAvailableAgentDefaultModel } from '@/lib/permission-groups/model-access.server'
import { createToolAccessGate } from '@/lib/permission-groups/operation-access'
import { getUserPermissionConfig } from '@/lib/permission-groups/permission-check'
import { getBlockOutputs } from '@/lib/workflows/blocks/outputs'
import { evaluatorMetricsValueSchema } from '@/lib/workflows/evaluator-metrics'
import { inputFormatValueSchema } from '@/lib/workflows/input-format-schema'
import { getBlock } from '@/blocks'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { resolveModelDefaults } from '@/providers/deployment-default-model'
import { EVALUATION_QUESTIONS_FIELD, questionsSchema } from '@/providers/evaluation/schema'
import { isAutoModel } from '@/providers/models'

export interface CurationViewer {
  workspaceId: string
  userId: string
  /** The turn's `TurnSecretAuthority.userIsActing`; unset counts no grants. */
  userIsActing?: boolean
}

const { $schema: _inputFormatVersion, ...inputFormatSchema } =
  z.toJSONSchema(inputFormatValueSchema)
const { $schema: _questionsVersion, ...evaluationQuestionsSchema } = z.toJSONSchema(questionsSchema)
const { $schema: _metricsVersion, ...evaluatorMetricsSchema } = z.toJSONSchema(
  evaluatorMetricsValueSchema
)

const outputConditionSchema = mothershipBlockDetailSchema.shape.outputs.valueType.shape.condition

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

/**
 * What a declared default the viewer's group denies falls back to: the deployment's default for
 * it with the group's gate applied (for Pi, the first Pi model both allow, or `''` when there is
 * none), else the built-in default.
 */
function gatedFallbackDefault(declared: string, isModelUsable: (model: string) => boolean): string {
  return resolveModelDefaults(isModelUsable)[declared] ?? DEFAULT_BLOCK_MODEL
}

/**
 * The model a new block of this viewer's actually starts on, as block creation decides it
 * (`createBlockFromParams`): the group's Agent default, then the published default unless
 * the group denies it. The published default is the one the deployment maps the declared
 * default to (`resolveModelDefaults`); Auto, which only built-in-default fields offer, falls back
 * like the built-in default. A denied default falls back as {@link gatedFallbackDefault} says, and
 * a field left with no model the viewer may run publishes no default.
 */
function withViewerModelDefault(
  detail: V2BlockDetail,
  config: PermissionGroupConfig | null
): V2BlockDetail {
  const field = detail.inputSchema.find((candidate) => candidate.id === 'model')
  if (typeof field?.defaultValue !== 'string') return detail
  const declared = field.defaultValue
  const isModelUsable = createModelAccessGate(config)
  const groupDefault = detail.id === 'agent' ? resolveAvailableAgentDefaultModel(config) : null
  const publishedDefault = isAutoModel(declared)
    ? declared
    : (resolveModelDefaults()[declared] ?? declared)
  const viewerDefault =
    groupDefault ??
    (isModelUsable(publishedDefault)
      ? publishedDefault
      : gatedFallbackDefault(isAutoModel(declared) ? DEFAULT_BLOCK_MODEL : declared, isModelUsable))
  if (viewerDefault === field.defaultValue) return detail
  return {
    ...detail,
    inputSchema: detail.inputSchema.map((candidate) => {
      if (candidate !== field) return candidate
      // No model the viewer may run: publish no default, so a new block starts empty.
      return viewerDefault
        ? { ...candidate, defaultValue: viewerDefault }
        : omit(candidate, ['defaultValue'])
    }),
  }
}

/** The JSON Schema a field's value must satisfy, for fields whose editor stores structured JSON. */
function valueSchemaFor(field: V2BlockDetail['inputSchema'][number]) {
  if (field.type === 'input-format') return inputFormatSchema
  if (field.id === EVALUATION_QUESTIONS_FIELD) return evaluationQuestionsSchema
  if (field.type === 'eval-input') return evaluatorMetricsSchema
  return undefined
}

function withValueSchemas(detail: V2BlockDetail): MothershipBlockDetail {
  let changed = false
  const inputSchema = detail.inputSchema.map((field) => {
    const valueSchema = valueSchemaFor(field)
    if (!valueSchema) return field
    changed = true
    return { ...field, valueSchema }
  })
  return changed ? { ...detail, inputSchema } : detail
}

/**
 * Publishes when an output is produced, in the condition shape the block's fields use. An output
 * gated on the operation is already listed under that operation, so it carries none.
 */
function withOutputConditions(detail: MothershipBlockDetail): MothershipBlockDetail {
  const declared = getBlock(detail.id)?.outputs ?? {}
  const outputs: MothershipBlockDetail['outputs'] = {}
  let changed = false
  for (const [key, output] of Object.entries(detail.outputs)) {
    const definition = declared[key]
    const parsed =
      typeof definition === 'object'
        ? outputConditionSchema.safeParse(definition.condition).data
        : undefined
    const condition = parsed && !isOperationGate(parsed) ? parsed : undefined
    outputs[key] = condition ? { ...output, condition } : output
    if (condition) changed = true
  }
  return changed ? { ...detail, outputs } : detail
}

/** Static hints follow the existing authorized read and per-viewer operation projection. */
export async function curateBlockDetail(
  result: AgentCliRawResult,
  viewer: CurationViewer
): Promise<AgentCliRawResult> {
  const config = await getUserPermissionConfig(turnSubject(viewer), viewer.workspaceId)
  const permitted = await curatePermittedBlockDetail(result, config)
  if (permitted.exitCode !== 0) return permitted
  const parsed = parseBlockDetail(permitted.stdout)
  if (!parsed) return permitted
  const detail = withValueSchemas(withViewerModelDefault(parsed, config))
  const hasInputFormat = detail.inputSchema.some((field) => field.type === 'input-format')
  let enriched = withModelHints(
    hasInputFormat
      ? { ...detail, outputs: projectBlockOutputs(getBlockOutputs(detail.id)) }
      : detail
  )
  enriched = withOutputConditions(withToolBindingHints(enriched))
  if (enriched === parsed) return permitted
  return { ...permitted, stdout: JSON.stringify(mothershipBlockDetailSchema.parse(enriched)) }
}
