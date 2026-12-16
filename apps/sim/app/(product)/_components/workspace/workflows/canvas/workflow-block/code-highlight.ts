import { findWorkflowReferenceTokens } from '@sim/utils/workflow-references'
import Prism from 'prismjs'
import { highlightWithReferences } from '@/app/(product)/_components/workspace/code-field/highlight'
import type { CodePreviewLanguage } from '@/app/(product)/_components/workspace/workflows/canvas/workflow-block/types'

/**
 * One line of the legacy `Code.Viewer` with `highlightWorkflowReferences`: Prism markup (its
 * grammars registered by `code-field/highlight`, as `class="token"` spans) with every
 * `{{ENV}}` and `<block.output>` reference restored as a `data-code-reference` span, so the grammar
 * never splits one.
 */
export function highlightCodeLine(source: string, language: CodePreviewLanguage): string {
  return highlightWithReferences(
    source,
    (text, hold) => {
      let masked = ''
      let cursor = 0
      for (const token of findWorkflowReferenceTokens(text)) {
        masked += text.slice(cursor, token.start) + hold(token.value)
        cursor = token.end
      }
      return masked + text.slice(cursor)
    },
    (masked) =>
      Prism.highlight(masked, Prism.languages[language] || Prism.languages.javascript, language)
  )
}

/** Gutter widths by line-number digit count, as every legacy code surface uses. */
const GUTTER_WIDTHS = [20, 20, 30, 38, 46, 54] as const

/** The legacy gutter width for a line count. */
export function calculateGutterWidth(lineCount: number): number {
  const digits = String(lineCount).length
  return GUTTER_WIDTHS[Math.min(digits - 1, GUTTER_WIDTHS.length - 1)]
}
