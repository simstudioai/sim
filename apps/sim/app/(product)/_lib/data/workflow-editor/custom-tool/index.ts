/**
 * What the custom tool editor reads, in Settings and in the tool input: the schema helpers, and
 * the triggers and patterns its code field highlights. Named apart from the
 * tool input's seam so Settings never bundles the editor's block and tool lookups.
 */

export {
  CODE_PLACEHOLDER,
  extractSchemaParameters,
  FUNCTION_NAME_LOCKED,
  SCHEMA_PLACEHOLDER,
  type SchemaParameter,
  validateCustomToolSchema,
} from '@/components/custom-tool-editor/custom-tool-schema'
export { checkTagTrigger } from '@/app/(product)/_lib/data/workflow-editor/reference-triggers'
export {
  createEnvVarPattern,
  createWorkflowVariablePattern,
} from '@/executor/utils/reference-validation'
