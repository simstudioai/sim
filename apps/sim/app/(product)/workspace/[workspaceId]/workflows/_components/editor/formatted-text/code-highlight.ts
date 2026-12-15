import { escapeHtml } from '@sim/utils/string'
import {
  type CodeFieldLanguage,
  highlightSyntax,
  highlightWithReferences,
} from '@/app/(product)/_components/workspace/code-field/highlight'
import {
  createEnvVarPattern,
  createReferencePattern,
} from '@/app/(product)/_lib/data/workflow-editor'
import type { WorkflowSearchTextHighlight } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/formatted-text/formatted-text'
import { getValidWorkflowSearchRange } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/formatted-text/formatted-text'
import { maskSecretText } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/formatted-text/password-mask'

const SEARCH_MATCH_PLACEHOLDER = '__WORKFLOW_SEARCH_MATCH__'

interface ReferenceHighlightOptions {
  /** Whether a `<...>` segment reads as a reachable reference. */
  isReference: (segment: string) => boolean
  /** Whether a `{{NAME}}` names a secret the viewer has. */
  isEnvVar: (name: string) => boolean
  search?: WorkflowSearchTextHighlight | null
}

/**
 * Syntax markup with `<block.output>` references and `{{SECRET}}` names marked in the reference
 * color and the active workflow-search match marked, the way every code field in the editor
 * highlights.
 */
export function highlightCode(
  code: string,
  language: CodeFieldLanguage | 'plain',
  { isReference, isEnvVar, search }: ReferenceHighlightOptions
): string {
  const range = getValidWorkflowSearchRange(code, search)
  const source = range
    ? `${code.slice(0, range.start)}${SEARCH_MATCH_PLACEHOLDER}${code.slice(range.end)}`
    : code
  const html = highlightWithReferences(
    source,
    (text, hold) =>
      text
        .replace(createEnvVarPattern(), (match) =>
          isEnvVar(match.slice(2, -2).trim()) ? hold(match) : match
        )
        .replace(createReferencePattern(), (match) => (isReference(match) ? hold(match) : match)),
    (masked) => highlightSyntax(masked, language)
  )
  if (!range) return html
  return html.replace(
    SEARCH_MATCH_PLACEHOLDER,
    () => `<mark data-code-search="">${escapeHtml(code.slice(range.start, range.end))}</mark>`
  )
}

/** Conceals a secret: the editor shows this markup over its transparent text. */
export function highlightMaskedCode(code: string): string {
  return escapeHtml(maskSecretText(code))
}
