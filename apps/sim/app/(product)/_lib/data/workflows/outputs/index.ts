/**
 * The block outputs a table column or custom block maps, read from a workflow's state. They read
 * the block registry, so only the panels that map outputs import them, and the views that load
 * on a table or settings page stay free of it.
 */

export {
  flattenWorkflowOutputs,
  getBlockExecutionOrder,
} from '@/lib/workflows/blocks/flatten-outputs'
export { TriggerUtils } from '@/lib/workflows/triggers/triggers'
export { isAnnotationOnlyBlock } from '@/executor/constants'
