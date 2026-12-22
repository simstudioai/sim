'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { registry } from '@sim/emcn/registry'
import { toError } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { ChartPreview } from '@/components/file-viewer/chart-preview'
import {
  CsvGridPreview,
  readCsvPreviewRecords,
  useCsvParse,
} from '@/components/file-viewer/csv-grid-preview'
import { MermaidDiagram } from '@/components/file-viewer/mermaid-diagram'
import styles from '@/components/file-viewer/preview-panel.module.css'
import { PreviewError } from '@/components/file-viewer/preview-shared'
import { resolvePreviewType } from '@/components/file-viewer/preview-type'
import { useResolvedTheme } from '@/components/file-viewer/use-resolved-theme'
import { ZoomablePreview } from '@/components/file-viewer/zoomable-preview'
import {
  SIM_ARTIFACT_SHELL,
  SIM_ARTIFACT_STYLESHEET,
  simTokenOverrides,
  usesSimArtifactStyles,
} from '@/lib/workspace-files/artifact-stylesheet'
import { compileSimPage, isSimPageSource } from '@/lib/workspace-files/page-compile'
import { useWorkspaceFileBinary } from '@/hooks/queries/workspace-files'

interface PreviewPanelProps {
  content: string
  mimeType: string | null
  filename: string
  workspaceId: string
  fileId: string
  fileKey: string
  isStreaming?: boolean
  /** A reader without write access: nothing is offered that would change the workspace. */
  readOnly?: boolean
}

/** The rendered side of a text file: a page, a table, an image, a diagram or a chart. */
export function PreviewPanel({
  content,
  mimeType,
  filename,
  workspaceId,
  fileId,
  fileKey,
  isStreaming,
  readOnly = false,
}: PreviewPanelProps) {
  const previewType = resolvePreviewType(mimeType, filename)
  if (previewType === 'html')
    return (
      <HtmlPreview
        content={content}
        isStreaming={isStreaming}
        workspaceId={workspaceId}
        fileId={fileId}
        fileKey={fileKey}
      />
    )
  if (previewType === 'csv')
    return (
      <CsvPreview
        content={content}
        workspaceId={workspaceId}
        file={{ id: fileId, key: fileKey, name: filename }}
        readOnly={readOnly}
      />
    )
  if (previewType === 'svg') return <SvgPreview content={content} />
  if (previewType === 'mermaid')
    return <MermaidDiagram definition={content} isStreaming={isStreaming} zoomable />
  if (previewType === 'chart')
    return <ChartPreview content={content} workspaceId={workspaceId} isStreaming={isStreaming} />
  return null
}

const HTML_PREVIEW_BASE_URL = 'about:srcdoc'
/** Stream batches: each srcdoc change reloads the frame, so a growing page refreshes this often. */
const STREAM_BATCH_MS = 2000

const HTML_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "object-src 'none'",
].join('; ')

/**
 * Runs inside the sandboxed frame: fragment links scroll the page, and every other link click is
 * handed to the host, which routes workspace links in the app and opens web links in a new tab.
 */
const HTML_PREVIEW_BOOTSTRAP = `<script>
(() => {
  const allowHref = (href) => /^\\s*javascript:/i.test(href)
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return
    const anchor = event.target.closest('a[href]')
    if (!(anchor instanceof HTMLAnchorElement)) return
    const href = anchor.getAttribute('href') || ''
    if (href.startsWith('#')) {
      event.preventDefault()
      location.hash = href
      let id = href.slice(1)
      try { id = decodeURIComponent(id) } catch {}
      const target = document.getElementById(id)
      if (target) {
        target.scrollIntoView()
        target.focus({ preventScroll: true })
      } else if (!id) {
        window.scrollTo(0, 0)
      }
      return
    }
    if (allowHref(href)) return
    event.preventDefault()
    if (href.startsWith('/workspace/') || /^https?:\\/\\//i.test(href)) {
      parent.postMessage({ __simPageNav: href }, '*')
    }
  }, true)
  document.addEventListener('submit', (event) => { event.preventDefault() }, true)
})()
</script>`

function stampTheme(html: string, theme: 'dark' | 'light'): string {
  if (!/<html[\s>]/i.test(html)) return html
  return html.replace(/<html(\s[^>]*)?>/i, (match, attrs: string | undefined) =>
    /\sdata-theme=/i.test(attrs ?? '') ? match : `<html data-theme="${theme}"${attrs ?? ''}>`
  )
}

/**
 * A page file stores its source and every surface compiles it on demand, partial source while it
 * streams included. Source whose header does not compile yet shows an empty themed shell, never raw
 * source. Raw HTML passes through.
 */
/** The sandboxed document an HTML or Sim page preview renders, themed and with in-frame navigation. */
export function buildHtmlPreviewDocument(
  content: string,
  theme: 'dark' | 'light' = 'light',
  workspaceId?: string
) {
  let html = content
  if (isSimPageSource(html)) html = compileSimPage(html, { workspaceId })
  else if (html.trimStart().startsWith('---'))
    html =
      '<!DOCTYPE html><html><head><meta name="sim-artifact"><title>Page</title></head><body></body></html>'
  const headInjection = [
    '<meta charset="utf-8">',
    `<base href="${HTML_PREVIEW_BASE_URL}">`,
    `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`,
    usesSimArtifactStyles(html)
      ? `<style>${SIM_ARTIFACT_STYLESHEET}</style><style>${simTokenOverrides(theme)}</style>${SIM_ARTIFACT_SHELL}`
      : '',
    HTML_PREVIEW_BOOTSTRAP,
  ].join('')
  if (/<head[\s>]/i.test(html))
    return stampTheme(
      html.replace(/<head(\s[^>]*)?>/i, (match) => `${match}${headInjection}`),
      theme
    )
  if (/<html[\s>]/i.test(html))
    return stampTheme(
      html.replace(/<html(\s[^>]*)?>/i, (match) => `${match}<head>${headInjection}</head>`),
      theme
    )
  return `<!DOCTYPE html><html data-theme="${theme}"><head>${headInjection}</head><body>${html}</body></html>`
}

/** While a page streams in, srcdoc updates are batched so the growing page stays readable. */
function useStreamBatchedValue(value: string, streaming: boolean): string {
  const [batched, setBatched] = useState(value)
  const lastAppliedAtRef = useRef(0)
  useEffect(() => {
    if (!streaming) {
      lastAppliedAtRef.current = 0
      setBatched(value)
      return
    }
    const elapsed = Date.now() - lastAppliedAtRef.current
    if (elapsed >= STREAM_BATCH_MS) {
      lastAppliedAtRef.current = Date.now()
      setBatched(value)
      return
    }
    const timer = setTimeout(() => {
      lastAppliedAtRef.current = Date.now()
      setBatched(value)
    }, STREAM_BATCH_MS - elapsed)
    return () => clearTimeout(timer)
  }, [value, streaming])
  return streaming ? batched : value
}

const WORKSPACE_IMAGE_SRC = /src="(\/api\/files\/view\/[^"]+)"/g

/**
 * The sandboxed frame has no cookies, so a workspace image would answer 401 inside it. The host
 * fetches each with its own session and hands the frame a data URI, which the frame's opaque
 * origin can still draw.
 */
function useInlinedWorkspaceImages(content: string): string {
  const [resolved, setResolved] = useState<Record<string, string>>({})
  const cacheRef = useRef<Map<string, string> | null>(null)
  cacheRef.current ??= new Map()
  useEffect(() => {
    const cache = cacheRef.current
    if (!cache) return
    const urls = [...content.matchAll(WORKSPACE_IMAGE_SRC)].map((match) => match[1])
    const missing = [...new Set(urls)].filter((url) => !cache.has(url))
    if (missing.length === 0) return
    let cancelled = false
    for (const url of missing) {
      // boundary-raw-fetch: binary image bytes for the cookie-less sandboxed preview
      fetch(url)
        .then((response) => (response.ok ? response.blob() : null))
        .then(
          (blob) =>
            new Promise<string | null>((resolve) => {
              if (!blob) return resolve(null)
              const reader = new FileReader()
              reader.onload = () =>
                resolve(typeof reader.result === 'string' ? reader.result : null)
              reader.onerror = () => resolve(null)
              reader.readAsDataURL(blob)
            })
        )
        .then((dataUri) => {
          if (!dataUri || cancelled) return
          cache.set(url, dataUri)
          setResolved((previous) => ({ ...previous, [url]: dataUri }))
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [content])
  return useMemo(
    () =>
      content.replace(WORKSPACE_IMAGE_SRC, (match, url: string) => {
        const dataUri = cacheRef.current?.get(url) ?? resolved[url]
        return dataUri ? `src="${dataUri}"` : match
      }),
    [content, resolved]
  )
}

interface HtmlPreviewProps {
  content: string
  isStreaming?: boolean
  workspaceId: string
  fileId: string
  fileKey: string
}

function HtmlPreview({ content, isStreaming, workspaceId, fileId, fileKey }: HtmlPreviewProps) {
  const theme = useResolvedTheme()
  const router = useRouter()
  const batched = useStreamBatchedValue(content, isStreaming === true)
  /**
   * A saved Sim page prefers the server-compiled document, which resolves chart references against
   * the table's current rows and inlines the chart runtime. The client compile stands in while it
   * loads, and always while the page is being edited.
   */
  const isSavedPage = isStreaming !== true && isSimPageSource(content)
  const served = useWorkspaceFileBinary(workspaceId, fileId, fileKey, { enabled: isSavedPage })
  const servedHtml = useMemo(
    () => (isSavedPage && served.data ? new TextDecoder().decode(served.data) : null),
    [isSavedPage, served.data]
  )
  const built = buildHtmlPreviewDocument(servedHtml ?? batched, theme, workspaceId)
  const srcDoc = useInlinedWorkspaceImages(built)
  const containerRef = useRef<HTMLDivElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [renderable, setRenderable] = useState(false)
  const [resumeNonce, setResumeNonce] = useState(0)

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // The sandboxed frame's origin is opaque ('null'), so bind to its window:
      // any other window holding a handle to this tab could post the same shape.
      if (event.source !== iframeRef.current?.contentWindow) return
      const href = (event.data as { __simPageNav?: unknown } | null)?.__simPageNav
      if (typeof href !== 'string') return
      if (href.startsWith('/workspace/')) {
        router.push(href)
        return
      }
      if (!/^https?:\/\//i.test(href)) return
      try {
        const url = new URL(href)
        if (url.origin === window.location.origin && url.pathname.startsWith('/workspace/')) {
          router.push(`${url.pathname}${url.search}${url.hash}`)
          return
        }
      } catch {}
      window.open(href, '_blank', 'noopener,noreferrer')
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [router])

  /** A frame that mounts at zero size never paints, so it waits for its container to have one. */
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    setRenderable(rect.width > 0 && rect.height > 0)
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setRenderable(entry.contentRect.width > 0 && entry.contentRect.height > 0)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  /** A tab restored from the background (or the back-forward cache) gets a fresh frame. */
  useEffect(() => {
    let hidden = false
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hidden = true
      else if (hidden) {
        hidden = false
        setResumeNonce((nonce) => nonce + 1)
      }
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setResumeNonce((nonce) => nonce + 1)
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  return (
    <div ref={containerRef} className={styles.html}>
      {renderable && (
        <iframe
          ref={iframeRef}
          key={resumeNonce}
          srcDoc={srcDoc}
          sandbox='allow-scripts'
          referrerPolicy='no-referrer'
          title='HTML preview'
          className={styles.frame}
        />
      )}
    </div>
  )
}

const SVG_LENGTH = /\swidth\s*=\s*["']\s*[\d.]+\s*(?:px|em|rem|pt|pc|cm|mm|in)?\s*["']/i

/**
 * What to draw an SVG at when it names no size of its own, which an image lays out at nothing: its
 * `viewBox`'s shape, as wide or as tall as a page, for the stage to fit.
 */
function unsizedSvgSize(markup: string) {
  const root = /<svg\b[^>]*>/i.exec(markup)?.[0]
  if (!root || SVG_LENGTH.test(root)) return null
  const viewBox = /\sviewBox\s*=\s*["']([^"']+)["']/i.exec(root)?.[1]
  const [, , width = 0, height = 0] =
    viewBox
      ?.trim()
      .split(/[\s,]+/)
      .map(Number) ?? []
  if (!(width > 0 && height > 0)) return null
  const scale = registry.sizePage / Math.max(width, height)
  return { width: width * scale, height: height * scale }
}

function SvgPreview({ content }: { content: string }) {
  const [blobUrl, setBlobUrl] = useState('')
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([content], { type: 'image/svg+xml' }))
    setBlobUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [content])
  const size = unsizedSvgSize(content)
  return (
    <ZoomablePreview>
      {blobUrl && (
        <img
          src={blobUrl}
          width={size?.width}
          height={size?.height}
          alt='SVG preview'
          draggable={false}
        />
      )}
    </ZoomablePreview>
  )
}

interface CsvPreviewProps {
  content: string
  workspaceId: string
  file: { id: string; key: string; name: string }
  readOnly: boolean
}

/** A CSV small enough to load whole, parsed in the browser and drawn on the spreadsheet grid. */
function CsvPreview({ content, workspaceId, file, readOnly }: CsvPreviewProps) {
  const { parse, error: loadError } = useCsvParse()
  const parsed = useMemo(() => {
    if (!parse) return null
    try {
      return { records: readCsvPreviewRecords(parse, content), error: null }
    } catch (error) {
      return { records: [], error: toError(error).message }
    }
  }, [parse, content])
  const error = loadError ?? parsed?.error
  if (error) return <PreviewError label='CSV' error={error} />
  if (!parsed) return null
  return (
    <CsvGridPreview
      records={parsed.records}
      workspaceId={workspaceId}
      file={file}
      readOnly={readOnly}
    />
  )
}
