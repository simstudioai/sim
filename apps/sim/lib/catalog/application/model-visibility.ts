import { omit } from '@sim/utils/object'
import type { CatalogBlockDetail } from '@/lib/catalog/projection/block-detail'
import type { BlockConfig } from '@/blocks/types'
import { isCatalogModelField } from '@/blocks/utils'
import { hiddenModelReason } from '@/providers/model-visibility'

/**
 * Drops the models this deployment does not allow (`hiddenModelReason`) from a block's catalog
 * model field, its advertised default included, so a caller is never offered a model it cannot
 * write or run. Applied at read time because the projection also feeds deployment-agnostic
 * generated catalogs.
 */
export function withoutHiddenModels(
  detail: CatalogBlockDetail,
  block: Pick<BlockConfig, 'subBlocks'>
): CatalogBlockDetail {
  if (!block.subBlocks.some(isCatalogModelField)) return detail
  const filter = (fields: CatalogBlockDetail['inputSchema']) =>
    fields.map((field) => {
      if (field.id !== 'model' || !field.options) return field
      const options = field.options.filter((option) => !hiddenModelReason(option.id))
      /** A hidden default is not advertised either, so a caller never copies one it cannot run. */
      return typeof field.defaultValue === 'string' && hiddenModelReason(field.defaultValue)
        ? { ...omit(field, ['defaultValue']), options }
        : { ...field, options }
    })
  return {
    ...detail,
    inputSchema: filter(detail.inputSchema),
    operationInputSchema: Object.fromEntries(
      Object.entries(detail.operationInputSchema).map(([operation, fields]) => [
        operation,
        filter(fields),
      ])
    ),
  }
}
