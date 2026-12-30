/** The Loop and Parallel type options, in the order the type picker lists them. */
const SUBFLOW_TYPE_LABELS = {
  loop: {
    for: 'For loop',
    forEach: 'For each',
    while: 'While loop',
    doWhile: 'Do while loop',
  },
  parallel: { count: 'Parallel count', collection: 'Parallel each' },
} as const

export const SUBFLOW_ITERATIONS_HINT = 'Whole number greater than 0'
export const PARALLEL_BATCH_SIZE_HINT = 'Run 1 to 20 parallel branches at a time'

/** The type picker's options for a Loop (`blockType` `loop`) or Parallel block. */
export function getSubflowTypeOptions(blockType: string) {
  const labels = blockType === 'loop' ? SUBFLOW_TYPE_LABELS.loop : SUBFLOW_TYPE_LABELS.parallel
  return Object.entries(labels).map(([value, label]) => ({ value, label }))
}

/** The label of the field below the type picker, which depends on the chosen type. */
export function getSubflowConfigLabel(blockType: string, subflowType: string): string {
  const isLoop = blockType === 'loop'
  if (subflowType === 'for' || subflowType === 'count') {
    return isLoop ? 'Loop iterations' : 'Parallel iterations'
  }
  if (subflowType === 'while' || subflowType === 'doWhile') return 'While condition'
  return isLoop ? 'Collection items' : 'Parallel items'
}
