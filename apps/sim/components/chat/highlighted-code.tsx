import { memo } from 'react'
import { highlight as prismHighlight, languages } from '@sim/emcn/prism'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-yaml'
import '@sim/emcn/components/code/code.css'
import { LRUCache } from 'lru-cache'

const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  jsx: 'javascript',
  sh: 'bash',
  shell: 'bash',
  html: 'markup',
  xml: 'markup',
  yml: 'yaml',
  py: 'python',
}

/**
 * Prism highlight output. Chat rows are virtualized, so a message re-highlights every time it
 * scrolls back into view; a component `useMemo` would not survive the unmount, so the cache lives
 * at module scope. Output for an unregistered language is never cached: it renders through the
 * JavaScript fallback, so caching it would keep serving that render if the real grammar registers
 * later in the session. Neither is a block still streaming: each tick is a new prefix of it, and
 * caching every one would evict the settled blocks.
 */
const highlightCache = new LRUCache<string, string>({ max: 512 })

function highlight(code: string, language: string, cache: boolean): string {
  const resolved = LANG_ALIASES[language] || language || 'javascript'
  const grammar = languages[resolved]
  if (!grammar) return prismHighlight(code, languages.javascript, resolved)

  if (!cache) return prismHighlight(code, grammar, resolved)
  const key = `${resolved}\n${code}`
  const cached = highlightCache.get(key)
  if (cached !== undefined) return cached
  const html = prismHighlight(code, grammar, resolved)
  highlightCache.set(key, html)
  return html
}

/**
 * Partition Prism output after highlighting the entire fence, so multiline
 * grammar state stays intact. Reopen crossing spans on each line: React can
 * retain unchanged line HTML instead of replacing every token in the fence.
 * This accepts only Prism's generated spans, never raw code or arbitrary HTML.
 */
function splitHighlightedLines(html: string): string[] {
  const lines: string[] = []
  const openSpans: string[] = []
  let line = ''
  let offset = 0
  for (const match of html.matchAll(/<span\b[^>]*>|<\/span>|\n/g)) {
    line += html.slice(offset, match.index)
    const token = match[0]
    offset = match.index + token.length
    if (token === '\n') {
      lines.push(`${line}${'</span>'.repeat(openSpans.length)}\n`)
      line = openSpans.join('')
    } else {
      if (token === '</span>') openSpans.pop()
      else openSpans.push(token)
      line += token
    }
  }
  lines.push(line + html.slice(offset))
  return lines
}

interface HighlightedLineProps {
  html: string
}

const HighlightedLine = memo(function HighlightedLine({ html }: HighlightedLineProps) {
  return <span dangerouslySetInnerHTML={{ __html: html }} />
})

interface HighlightedCodeProps {
  code: string
  language: string
  /** False while the block streams. */
  cache?: boolean
}

/** A code block's Prism-highlighted lines, loaded apart from the markdown renderer. */
export function HighlightedCode({ code, language, cache = true }: HighlightedCodeProps) {
  return splitHighlightedLines(highlight(code, language, cache)).map((line, index) => (
    <HighlightedLine key={index} html={line} />
  ))
}
