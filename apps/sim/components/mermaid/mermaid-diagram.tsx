'use client'

import { memo, useEffect, useState } from 'react'
import { FieldError } from '@sim/emcn'
import { toError } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { truncate } from '@sim/utils/string'
import { useTheme } from 'next-themes'
import { mermaidWorkflowCss, readMermaidThemeVariables } from '@/components/mermaid/mermaid-theme'

/** First-line keywords that start a Mermaid diagram definition. */
const MERMAID_OPENERS =
  /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey-beta|xychart-beta|block-beta|packet-beta|kanban|architecture-beta|zenuml|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment)\b/

/**
 * Whether a code block's text reads as a Mermaid definition (its first non-empty line opens with a
 * known diagram keyword). Lets an untagged ```` ``` ```` block of Mermaid render as a diagram — the
 * same lightweight heuristic Linear and GitHub use — without loading the (heavy) `mermaid` library
 * for ordinary code.
 */
export function looksLikeMermaid(text: string): boolean {
  const firstLine = text.split('\n').find((line) => line.trim().length > 0)
  return firstLine !== undefined && MERMAID_OPENERS.test(firstLine.trim())
}

/**
 * Process-lifetime cache of rendered SVGs, keyed by theme + definition. Toggling a diagram's source
 * view and back unmounts/remounts this component; without the cache the remount would re-render from
 * scratch and flash a loading frame. A small cap keeps it from growing unbounded.
 */
const SVG_CACHE_LIMIT = 64
const svgCache = new Map<string, string>()
function cacheSvg(key: string, value: string): void {
  if (svgCache.size >= SVG_CACHE_LIMIT) {
    const oldest = svgCache.keys().next().value
    if (oldest !== undefined) svgCache.delete(oldest)
  }
  svgCache.set(key, value)
}

/** Some Mermaid errors quote the whole definition, which the preview already shows below. */
const MAX_ERROR_LENGTH = 500

interface MermaidSourcePreviewProps {
  definition: string
  isRendering: boolean
  error?: string
}

/** A definition's source under a `mermaid` header, with the parser's message when it was refused. */
export function MermaidSourcePreview({
  definition,
  isRendering,
  error,
}: MermaidSourcePreviewProps) {
  return (
    <div className='my-4 overflow-hidden rounded-lg border border-[var(--border)]'>
      <div className='flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface-3)] px-3 py-1.5'>
        <span className='text-caption text-[var(--text-muted)]'>mermaid</span>
        {(isRendering || error) && (
          <span className='text-caption text-[var(--text-muted)]'>
            {isRendering ? 'Rendering…' : 'Invalid diagram'}
          </span>
        )}
      </div>
      <FieldError className='border-b border-[var(--border)] px-4 py-2 font-mono break-words whitespace-pre-wrap'>
        {error}
      </FieldError>
      <div className='code-editor-theme bg-[var(--surface-5)]'>
        <pre className='m-0 overflow-x-auto p-4 font-mono text-control leading-5 whitespace-pre text-[var(--text-primary)]'>
          <code>{definition}</code>
        </pre>
      </div>
    </div>
  )
}

interface MermaidRender {
  /** The drawn SVG markup for the current definition and theme, or `null` until it is drawn. */
  svg: string | null
  /** Why the definition was refused, or `null`. A streaming definition is never refused. */
  error: string | null
  isRendering: boolean
  /** Changes with the definition and theme, so a frame around the SVG can reset with it. */
  renderKey: string
}

/**
 * Draws a Mermaid definition to SVG, lazy-loading the (heavy) `mermaid` library on first use and
 * caching the result per theme. A streaming definition waits until it parses instead of failing.
 */
export function useMermaidRender(definition: string, isStreaming: boolean): MermaidRender {
  const { resolvedTheme } = useTheme()
  const mermaidTheme = resolvedTheme === 'dark' ? 'dark' : 'default'
  const trimmedDefinition = definition.trim()
  const cacheKey = `${mermaidTheme}\u0000${trimmedDefinition}`
  const [svg, setSvg] = useState<string | null>(() => svgCache.get(cacheKey) ?? null)
  const [error, setError] = useState<string | null>(null)
  const [isRendering, setIsRendering] = useState(false)
  const [renderedKey, setRenderedKey] = useState<string | null>(() =>
    svgCache.has(cacheKey) ? cacheKey : null
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!trimmedDefinition) {
      setSvg(null)
      setError(null)
      setIsRendering(false)
      setRenderedKey(null)
      return
    }

    const cached = svgCache.get(cacheKey)
    if (cached) {
      setSvg(cached)
      setRenderedKey(cacheKey)
      setError(null)
      setIsRendering(false)
      return
    }

    let cancelled = false
    const renderDelay = isStreaming ? 150 : 0

    async function render() {
      try {
        setIsRendering(true)
        const { default: mermaid } = await import('mermaid')
        if (cancelled) return

        const themeVariables = readMermaidThemeVariables(
          document.documentElement,
          mermaidTheme === 'dark'
        )
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          // Without this, a diagram that fails to draw leaves its unsanitized markup in the document.
          suppressErrorRendering: true,
          theme: 'base',
          themeCSS: mermaidWorkflowCss(String(themeVariables.fontFamily)),
          flowchart: {
            curve: 'basis',
            padding: 12,
            nodeSpacing: 36,
            rankSpacing: 56,
            wrappingWidth: 180,
          },
          themeVariables,
        })
        mermaid.setParseErrorHandler?.(() => undefined)

        if (isStreaming) {
          const parsed = await mermaid.parse(trimmedDefinition, { suppressErrors: true })
          if (!parsed) {
            if (!cancelled) {
              setError(null)
            }
            return
          }
        } else {
          await mermaid.parse(trimmedDefinition)
        }

        const { svg: rendered } = await mermaid.render(
          `mermaid-${generateShortId(8)}`,
          trimmedDefinition
        )
        if (!cancelled) {
          cacheSvg(cacheKey, rendered)
          setSvg(rendered)
          setRenderedKey(cacheKey)
          setError(null)
        }
      } catch (err) {
        if (!cancelled) {
          if (isStreaming) {
            setError(null)
          } else {
            setError(truncate(toError(err).message || "Couldn't render diagram", MAX_ERROR_LENGTH))
            setSvg(null)
            setRenderedKey(null)
          }
        }
      } finally {
        if (!cancelled) {
          setIsRendering(false)
        }
      }
    }

    setError(null)
    const timer = window.setTimeout(() => {
      render()
    }, renderDelay)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [trimmedDefinition, isStreaming, mermaidTheme, cacheKey])

  return {
    svg: renderedKey === cacheKey ? svg : null,
    error,
    isRendering,
    renderKey: cacheKey,
  }
}

interface MermaidDiagramProps {
  definition: string
  isStreaming?: boolean
  /** Wrapper class for the drawn SVG. */
  className?: string
}

/**
 * A Mermaid definition drawn inline, falling back to its source (with the parser's message) when
 * it is refused. Shared by chat replies and the rich markdown editor's ` ```mermaid ` block; the
 * file preview frames the same render in its zoomable canvas.
 */
export const MermaidDiagram = memo(function MermaidDiagram({
  definition,
  isStreaming = false,
  className,
}: MermaidDiagramProps) {
  const { svg, error, isRendering } = useMermaidRender(definition, isStreaming)
  if (error) {
    return <MermaidSourcePreview definition={definition} isRendering={false} error={error} />
  }
  if (svg) {
    return (
      <div
        className={className ?? 'my-4 overflow-auto rounded-lg'}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    )
  }
  if (isStreaming) {
    return <MermaidSourcePreview definition={definition} isRendering={isRendering} />
  }
  // Not yet drawn: hold the diagram's own frame (not a distinct card) so the fill-in is seamless.
  return <div className={className ?? 'my-4 min-h-24 overflow-auto rounded-lg'} />
})
