import { escapeRegExp } from '@sim/utils/string'
import {
  highlightSyntax,
  highlightWithReferences,
} from '@/app/(product)/_components/workspace/code-field/highlight'
import {
  createEnvVarPattern,
  createWorkflowVariablePattern,
  type SchemaParameter,
} from '@/app/(product)/_lib/data/workflow-editor/custom-tool'

/**
 * A custom tool's function body: JavaScript markup with `{{SECRET}}` names, `<variable.name>`
 * references and the schema's parameter names marked in the reference color.
 */
export function highlightCustomToolCode(
  code: string,
  schemaParameters: readonly SchemaParameter[]
): string {
  return highlightWithReferences(
    code,
    (text, hold) => {
      let masked = text.replace(createEnvVarPattern(), hold)
      masked = masked.replace(createWorkflowVariablePattern(), hold)
      for (const param of schemaParameters) {
        masked = masked.replace(new RegExp(`\\b(${escapeRegExp(param.name)})\\b`, 'g'), hold)
      }
      return masked
    },
    (masked) => highlightSyntax(masked, 'javascript')
  )
}
