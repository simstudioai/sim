import { omit } from '@sim/utils/object'
import type { CatalogBlockDetail } from '@/lib/catalog/projection/block-detail'
import type { BlockConfig } from '@/blocks/types'
import { isCatalogModelField } from '@/blocks/utils'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import { hiddenModelReason } from '@/providers/model-visibility'

type CatalogField = CatalogBlockDetail['inputSchema'][number]

function mapFields(
  detail: CatalogBlockDetail,
  map: (field: CatalogField) => CatalogField
): CatalogBlockDetail {
  return {
    ...detail,
    inputSchema: detail.inputSchema.map(map),
    operationInputSchema: Object.fromEntries(
      Object.entries(detail.operationInputSchema).map(([operation, fields]) => [
        operation,
        fields.map(map),
      ])
    ),
  }
}

/**
 * A model field declaring the built-in default stands for the deployment's default model
 * (`DEFAULT_MODEL`), so the catalog publishes that one: a caller that copies the advertised
 * default must get the model an empty field would run.
 */
function withDeploymentDefaultModel(detail: CatalogBlockDetail): CatalogBlockDetail {
  const deploymentDefault = resolveDeploymentDefaultModel()
  if (deploymentDefault === DEFAULT_BLOCK_MODEL) return detail
  return mapFields(detail, (field) =>
    field.id === 'model' && field.defaultValue === DEFAULT_BLOCK_MODEL
      ? { ...field, defaultValue: deploymentDefault }
      : field
  )
}

/**
 * Drops the models this deployment does not allow (`hiddenModelReason`) from a block's catalog
 * model field, its advertised default included, so a caller is never offered a model it cannot
 * write or run.
 */
function withoutHiddenModels(
  detail: CatalogBlockDetail,
  block: Pick<BlockConfig, 'subBlocks'>
): CatalogBlockDetail {
  if (!block.subBlocks.some(isCatalogModelField)) return detail
  return mapFields(detail, (field) => {
    if (field.id !== 'model' || !field.options) return field
    const options = field.options.filter((option) => !hiddenModelReason(option.id))
    return typeof field.defaultValue === 'string' && hiddenModelReason(field.defaultValue)
      ? { ...omit(field, ['defaultValue']), options }
      : { ...field, options }
  })
}

/**
 * A block's catalog detail as this deployment serves it: model fields advertise the deployment's
 * default model and only the models it allows. Every catalog read that publishes block details
 * applies it, at read time, because the projection also feeds deployment-agnostic generated
 * catalogs.
 */
export function withDeploymentModels(
  detail: CatalogBlockDetail,
  block: Pick<BlockConfig, 'subBlocks'>
): CatalogBlockDetail {
  return withoutHiddenModels(withDeploymentDefaultModel(detail), block)
}
