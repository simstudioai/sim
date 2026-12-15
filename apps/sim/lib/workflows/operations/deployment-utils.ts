import { resolveStartCandidates, StartBlockPath } from '@/lib/workflows/triggers/triggers'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

/** An example value for each input type the API's Start block accepts. */
const EXAMPLE_VALUES: Record<string, unknown> = {
  string: 'example',
  number: 42,
  boolean: true,
  object: { key: 'value' },
  array: [1, 2, 3],
  'file[]': [
    {
      data: 'data:application/pdf;base64,...',
      type: 'file',
      name: 'document.pdf',
      mime: 'application/pdf',
    },
  ],
}

/**
 * An example input for the open workflow's API deployment: one example value per field of the
 * Start block the API runs, keyed by field name. Empty when the workflow takes no input.
 */
export function buildInputExample(): Record<string, unknown> {
  const { blocks } = useWorkflowStore.getState()
  const candidates = resolveStartCandidates(blocks, { execution: 'api' })
  const target =
    candidates.find((candidate) => candidate.path === StartBlockPath.UNIFIED) ??
    candidates.find((candidate) => candidate.path === StartBlockPath.SPLIT_API) ??
    candidates.find((candidate) => candidate.path === StartBlockPath.SPLIT_INPUT) ??
    candidates.find((candidate) => candidate.path === StartBlockPath.LEGACY_STARTER)
  if (!target) return {}

  const inputFormat = useSubBlockStore.getState().getValue(target.block.id, 'inputFormat')
  const example: Record<string, unknown> = {}
  if (!Array.isArray(inputFormat)) return example
  for (const field of inputFormat) {
    if (typeof field !== 'object' || field === null) continue
    const { name, type } = field as { name?: unknown; type?: unknown }
    if (typeof name !== 'string' || !name || typeof type !== 'string') continue
    if (Object.hasOwn(EXAMPLE_VALUES, type)) example[name] = EXAMPLE_VALUES[type]
  }
  return example
}
