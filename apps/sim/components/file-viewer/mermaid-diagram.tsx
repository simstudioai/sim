'use client'

import { useEffect, useRef, useState } from 'react'
import { toError } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import styles from '@/components/file-viewer/mermaid-diagram.module.css'
import { mermaidWorkflowCss } from '@/components/file-viewer/mermaid-theme'
import { PreviewError } from '@/components/file-viewer/preview-shared'
import { tokenColors } from '@/components/file-viewer/resolve-colors'
import { useResolvedTheme } from '@/components/file-viewer/use-resolved-theme'
import { ZoomablePreview } from '@/components/file-viewer/zoomable-preview'

/** First-line keywords that open a Mermaid definition, so an untagged fence renders as a diagram. */
const MERMAID_OPENERS =
  /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey-beta|xychart-beta|block-beta|packet-beta|kanban|architecture-beta|zenuml|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment)\b/

export function looksLikeMermaid(text: string): boolean {
  const firstLine = text.split('\n').find((line) => line.trim().length > 0)
  return firstLine !== undefined && MERMAID_OPENERS.test(firstLine.trim())
}

/** Waits out a burst of streamed edits before parsing the definition again. */
const STREAMING_RENDER_DELAY_MS = 150
const SVG_CACHE_LIMIT = 64
const svgCache = new Map<string, string>()

function cacheSvg(key: string, value: string) {
  if (svgCache.size >= SVG_CACHE_LIMIT) {
    const oldest = svgCache.keys().next().value
    if (oldest !== undefined) svgCache.delete(oldest)
  }
  svgCache.set(key, value)
}

const THEME_TOKENS = [
  '--color-background',
  '--color-text',
  '--color-text-muted',
  '--color-subtle',
  '--color-plot-1',
  '--color-plot-2',
  '--color-plot-3',
  '--color-plot-4',
] as const

/**
 * Mermaid's base theme, colored from the page's tokens. The tint is laid over the page's color, as
 * Mermaid paints shapes over the lines that join them. Nodes carry the tint and a group is its
 * outline, so a node reads inside one.
 */
function themeVariables(host: HTMLElement, dark: boolean) {
  const c = tokenColors(host, THEME_TOKENS, '--color-background')
  const background = c['--color-background']
  const tint = c['--color-subtle']
  const text = c['--color-text']
  const line = c['--color-text-muted']
  return {
    darkMode: dark,
    fontFamily: getComputedStyle(host).fontFamily,
    fontSize: '14px',
    background,
    primaryColor: tint,
    primaryTextColor: text,
    primaryBorderColor: tint,
    secondaryColor: tint,
    secondaryTextColor: text,
    secondaryBorderColor: tint,
    tertiaryColor: tint,
    tertiaryTextColor: text,
    tertiaryBorderColor: tint,
    mainBkg: tint,
    nodeBorder: tint,
    textColor: text,
    lineColor: line,
    clusterBkg: background,
    clusterBorder: tint,
    edgeLabelBackground: background,
    noteBkgColor: tint,
    noteTextColor: text,
    noteBorderColor: tint,
    actorBkg: tint,
    actorBorder: tint,
    actorTextColor: text,
    actorLineColor: line,
    signalColor: line,
    signalTextColor: text,
    labelBoxBkgColor: tint,
    labelBoxBorderColor: tint,
    labelTextColor: text,
    loopTextColor: text,
    sequenceNumberColor: background,
    pie1: c['--color-plot-1'],
    pie2: c['--color-plot-2'],
    pie3: c['--color-plot-3'],
    pie4: c['--color-plot-4'],
    pieStrokeColor: background,
    pieTitleTextColor: text,
    pieSectionTextColor: dark ? background : text,
    pieLegendTextColor: text,
  }
}

/** The diagram at its own width, which Mermaid writes as a cap on a fluid one, for a stage to scale. */
function atOwnWidth(markup: string) {
  const width = /max-width:\s*([\d.]+)px/.exec(markup)?.[1]
  return width ? markup.replace('width="100%"', `width="${width}"`) : markup
}

interface MermaidDiagramProps {
  definition: string
  /** A definition still being written: a partial one keeps the last good diagram, without error. */
  isStreaming?: boolean
  /** Fills its parent with a zoomable, pannable stage instead of sitting in a document's flow. */
  zoomable?: boolean
}

/**
 * A Mermaid diagram, rendered strict and themed to the surface. An invalid one shows its source in a
 * document, and why it cannot be drawn on a stage of its own.
 */
export function MermaidDiagram({ definition, isStreaming = false, zoomable }: MermaidDiagramProps) {
  const theme = useResolvedTheme()
  const hostRef = useRef<HTMLDivElement>(null)
  const trimmed = definition.trim()
  const cacheKey = `${theme}\u0000${trimmed}`
  const [svg, setSvg] = useState<{ key: string; markup: string } | null>(() => {
    const cached = svgCache.get(cacheKey)
    return cached ? { key: cacheKey, markup: cached } : null
  })
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!trimmed) {
      setSvg(null)
      setError(null)
      return
    }
    const cached = svgCache.get(cacheKey)
    if (cached) {
      setSvg({ key: cacheKey, markup: cached })
      setError(null)
      return
    }
    let cancelled = false
    const render = async () => {
      try {
        const host = hostRef.current
        if (!host) return
        const { default: mermaid } = await import('mermaid')
        if (cancelled) return
        const variables = themeVariables(host, theme === 'dark')
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          /** Otherwise a diagram that parses but cannot be drawn leaves Mermaid's own error on the page. */
          suppressErrorRendering: true,
          theme: 'base',
          themeCSS: mermaidWorkflowCss(String(variables.fontFamily)),
          flowchart: {
            curve: 'basis',
            padding: 12,
            nodeSpacing: 36,
            rankSpacing: 56,
            wrappingWidth: 180,
          },
          themeVariables: variables,
        })
        mermaid.setParseErrorHandler?.(() => undefined)
        if (isStreaming) {
          const parsed = await mermaid.parse(trimmed, { suppressErrors: true })
          if (!parsed) return
        } else {
          await mermaid.parse(trimmed)
        }
        const { svg: rendered } = await mermaid.render(`mermaid-${generateShortId(8)}`, trimmed)
        if (cancelled) return
        cacheSvg(cacheKey, rendered)
        setSvg({ key: cacheKey, markup: rendered })
        setError(null)
      } catch (failure) {
        if (cancelled || isStreaming) return
        setError(toError(failure).message || 'Failed to render diagram')
        setSvg(null)
      }
    }
    setError(null)
    const timer = setTimeout(() => void render(), isStreaming ? STREAMING_RENDER_DELAY_MS : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [trimmed, isStreaming, theme, cacheKey])

  const current = svg?.key === cacheKey ? svg.markup : null
  if (error || (isStreaming && !current))
    return (
      <div ref={hostRef} className={zoomable ? styles.stage : styles.definition}>
        {error && zoomable ? (
          <PreviewError label='diagram' error={error} />
        ) : (
          <pre className={styles.source}>
            {error && <span className={styles.invalid}>Invalid diagram</span>}
            <code>{definition}</code>
          </pre>
        )}
      </div>
    )
  if (current && zoomable)
    return (
      <div ref={hostRef} className={styles.stage}>
        <ZoomablePreview key={cacheKey}>
          <div dangerouslySetInnerHTML={{ __html: atOwnWidth(current) }} />
        </ZoomablePreview>
      </div>
    )
  return (
    <div
      ref={hostRef}
      className={styles.inline}
      dangerouslySetInnerHTML={current ? { __html: current } : undefined}
    />
  )
}
