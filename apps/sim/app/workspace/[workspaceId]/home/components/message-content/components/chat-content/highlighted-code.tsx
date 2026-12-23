import { highlight as prismHighlight, languages } from '@sim/emcn/prism'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-yaml'
import '@sim/emcn/components/code/code.css'
import { LRUCache } from 'lru-cache'
import { HighlightedLines } from '@/app/workspace/[workspaceId]/home/components/message-content/components/chat-content/highlighted-lines'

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

interface HighlightedCodeProps {
  code: string
  language: string
  /** False while the block streams. */
  cache?: boolean
}

/** A code block's Prism-highlighted lines, loaded apart from the markdown renderer. */
export function HighlightedCode({ code, language, cache = true }: HighlightedCodeProps) {
  return <HighlightedLines html={highlight(code, language, cache)} />
}
