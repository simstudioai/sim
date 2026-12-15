import { escapeHtml } from '@sim/utils/string'
import Prism from 'prismjs'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-json'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-typescript'

/** A language the code field and the code viewer highlight, named as the editor stores it. */
export type CodeFieldLanguage = 'javascript' | 'typescript' | 'python' | 'json' | 'shell'

function prismLanguage(language: CodeFieldLanguage): string {
  return language === 'shell' ? 'bash' : language
}

/**
 * Prism markup for `code`, or escaped text when the grammar is missing. Token classes become
 * `data-token` attributes, which the field's module styles without reaching for global classes.
 */
export function highlightSyntax(code: string, language: CodeFieldLanguage | 'plain'): string {
  if (language === 'plain') return escapeHtml(code)
  const name = prismLanguage(language)
  // The route also bundles Prism's core build for Notes; a grammar registers on whichever instance
  // held `window.Prism` when it evaluated.
  const shared = (globalThis as { Prism?: typeof Prism }).Prism
  const grammar = Prism.languages[name] ?? shared?.languages[name]
  if (!grammar) return escapeHtml(code)
  return Prism.highlight(code, grammar, name).replace(
    /class="token ([^"]*)"/g,
    (_, kinds: string) => `data-token="${kinds}"`
  )
}

/**
 * Highlights `source` with the references `mask` holds out of the grammar, so a grammar never
 * splits one, and restores each as a `data-code-reference` span. `mask` replaces each reference
 * with what `hold` returns; the placeholders never collide with text already in `source`.
 */
export function highlightWithReferences(
  source: string,
  mask: (text: string, hold: (original: string) => string) => string,
  highlight: (masked: string) => string
): string {
  let prefix = '__SIM_CODE_REFERENCE_'
  while (source.includes(prefix)) prefix += '_'
  const held: string[] = []
  let html = highlight(mask(source, (original) => `${prefix}${held.push(original) - 1}__`))
  held.forEach((original, index) => {
    html = html.replace(
      `${prefix}${index}__`,
      () => `<span data-code-reference="">${escapeHtml(original)}</span>`
    )
  })
  return html
}
