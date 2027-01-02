'use client'

import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useTheme } from 'next-themes'
import '@sim/emcn/components/code/code.css'
import { MermaidSourcePreview, useMermaidRender } from '@/components/mermaid/mermaid-diagram'
import {
  SIM_ARTIFACT_SHELL,
  SIM_ARTIFACT_STYLESHEET,
  simTokenOverrides,
  usesSimArtifactStyles,
} from '@/lib/workspace-files/artifact-stylesheet'
import {
  compileSimPage,
  isSimPageSource,
  simPageHeaderError,
} from '@/lib/workspace-files/page-compile'
import { ChartPreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/chart-preview'
import {
  CsvGridPreview,
  readCsvPreviewRecords,
  useCsvParse,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/csv-grid-preview'
import type { CsvImportFileDescriptor } from '@/app/workspace/[workspaceId]/files/components/file-viewer/csv-import'
import { resolvePreviewType } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-capabilities'
import {
  PreviewError,
  previewFailureReason,
  PreviewLoadingFrame,
  PreviewNotice,
  TRANSPARENCY_GRID,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import { ReadOnlySource } from '@/app/workspace/[workspaceId]/files/components/file-viewer/read-only-source'
import { useHtmlFrameMessages } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-html-frame-messages'
import { useInlinedPreviewImages } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-inlined-preview-images'
import { ZoomablePreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/zoomable-preview'
import { useWorkspaceFileBinary } from '@/hooks/queries/workspace-files'

interface PreviewPanelProps {
  content: string
  mimeType: string | null
  filename: string
  workspaceId: string
  fileId: string
  fileKey: string
  isStreaming?: boolean
  /**
   * Read-only surface (e.g. the public share page) — disables interactive
   * affordances such as the CSV "Import as a table" action, which needs an
   * authenticated workspace import.
   */
  readOnly?: boolean
}

export const PreviewPanel = memo(function PreviewPanel({
  content,
  mimeType,
  filename,
  workspaceId,
  fileId,
  fileKey,
  isStreaming,
  readOnly,
}: PreviewPanelProps) {
  const previewType = resolvePreviewType(mimeType, filename)

  if (previewType === 'html') {
    /** A header still streaming in is not an error yet; the preview holds the empty page. */
    const headerError = isStreaming ? null : simPageHeaderError(content)
    if (headerError)
      return (
        <div className='flex min-h-0 flex-1 flex-col'>
          <PreviewNotice>
            Showing the source because the --- block that opens this file is not a valid Sim page
            header: {headerError}
          </PreviewNotice>
          <ReadOnlySource key={fileId} content={content} name={filename} type={mimeType ?? ''} />
        </div>
      )
    return (
      <HtmlPreview
        key={fileId}
        content={content}
        isStreaming={isStreaming}
        workspaceId={workspaceId}
        fileId={fileId}
        fileKey={fileKey}
      />
    )
  }
  if (previewType === 'csv')
    return (
      <CsvPreview
        content={content}
        workspaceId={workspaceId}
        file={{ id: fileId, name: filename }}
        readOnly={readOnly}
      />
    )
  if (previewType === 'svg') return <SvgPreview content={content} />
  if (previewType === 'mermaid')
    return <MermaidFilePreview content={content} isStreaming={isStreaming} />
  if (previewType === 'chart')
    return <ChartPreview content={content} workspaceId={workspaceId} isStreaming={isStreaming} />

  return null
})

const logger = createLogger('PreviewPanel')

const HTML_PREVIEW_BASE_URL = 'about:srcdoc'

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

const HTML_PREVIEW_BOOTSTRAP = `<script>
(() => {
  /** Captured now because the page's own scripts may declare a global named parent. */
  const host = parent
  const isScriptHref = (href) => /^\\s*javascript:/i.test(href)

  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element)) return
      const anchor = event.target.closest('a[href]')
      if (!(anchor instanceof HTMLAnchorElement)) return
      const href = anchor.getAttribute('href') || ''
      /** The host's base-uri CSP can reject about:srcdoc; fragments must stay in this document. */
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
      if (isScriptHref(href)) return
      event.preventDefault()
      // The sandbox can neither navigate nor open windows, so hand the click
      // to the host: workspace routes go through the app router, external
      // http(s) links open a new tab, mail and phone links open their app.
      if (href.startsWith('/workspace/') || /^(?:https?:\\/\\/|mailto:|tel:)/i.test(href)) {
        host.postMessage(
          { __simPageNav: href },
          { targetOrigin: '*', includeUserActivation: true }
        )
      }
    },
    true
  )

  document.addEventListener(
    'submit',
    (event) => {
      event.preventDefault()
    },
    true
  )

  /**
   * Tells the host this document is alive: on load, since a check sent while it was loading is
   * lost, and whenever the host asks.
   */
  const reportAlive = () => host.postMessage({ __simPageAlive: true }, '*')
  reportAlive()
  window.addEventListener('message', (event) => {
    if (event.source === host && event.data?.__simPagePing) reportAlive()
  })

  const reportedOrigins = new Set()
  document.addEventListener('securitypolicyviolation', (event) => {
    const origin = /^https?:\\/\\/[^/]+/i.exec(event.blockedURI)?.[0]
    if (!origin || event.disposition !== 'enforce' || reportedOrigins.has(origin)) return
    reportedOrigins.add(origin)
    host.postMessage({ __simPageBlocked: origin }, '*')
  })
})()
</script>`

function stampTheme(html: string, theme: 'dark' | 'light'): string {
  if (/<html[\s>]/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (match, attrs: string | undefined) =>
      /\sdata-theme=/i.test(attrs ?? '') ? match : `<html data-theme="${theme}"${attrs ?? ''}>`
    )
  }
  return html
}

export function buildHtmlPreviewDocument(
  content: string,
  theme: 'dark' | 'light' = 'light',
  workspaceId?: string
): string {
  // The pdf model: a page file STORES its source (frontmatter + markdown +
  // sim: fences) and every rendering surface compiles on demand. Partial
  // source mid-stream compiles too, so the page builds up live as the agent
  // appends. Raw HTML (bespoke and legacy stored-compiled pages) skips this.
  if (isSimPageSource(content)) {
    content = compileSimPage(content, { workspaceId })
  } else if (content.trimStart().startsWith('---')) {
    // Page source whose frontmatter is still streaming in. Hold the empty
    // themed shell (the marker pulls the stylesheet in below) until a
    // compilable snapshot arrives; PreviewPanel shows the source of a saved
    // file whose header is invalid.
    content =
      '<!DOCTYPE html><html><head><meta name="sim-artifact"><title>Page</title></head><body></body></html>'
  }
  const headInjection = [
    '<meta charset="utf-8">',
    `<base href="${HTML_PREVIEW_BASE_URL}">`,
    `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`,
    // Ahead of the page's own <style>, so anything it declares still wins. The
    // token overrides follow the sheet so the app's live values beat its
    // fallbacks, and the shell follows both.
    usesSimArtifactStyles(content)
      ? `<style>${SIM_ARTIFACT_STYLESHEET}</style><style>${simTokenOverrides(theme)}</style>${SIM_ARTIFACT_SHELL}`
      : '',
    HTML_PREVIEW_BOOTSTRAP,
  ].join('')

  if (/<head[\s>]/i.test(content)) {
    return stampTheme(
      content.replace(/<head(\s[^>]*)?>/i, (match) => `${match}${headInjection}`),
      theme
    )
  }

  if (/<html[\s>]/i.test(content)) {
    return stampTheme(
      content.replace(/<html(\s[^>]*)?>/i, (match) => `${match}<head>${headInjection}</head>`),
      theme
    )
  }

  return `<!DOCTYPE html><html data-theme="${theme}"><head>${headInjection}</head><body>${content}</body></html>`
}

const STREAM_BATCH_MS = 2000
const TYPING_DEBOUNCE_MS = 400

/** How long the frame may take to answer before it is taken for dead and remounted. */
const FRAME_REPLY_TIMEOUT_MS = 2000

/**
 * Paces iframe content updates, since every one replaces the srcDoc (a full
 * document reload). While an agent streams, ~2s batches keep the growing page
 * readable; off-stream, an edit lands once typing pauses.
 */
function usePacedValue(value: string, streaming: boolean): string {
  const [paced, setPaced] = useState(value)
  const lastAppliedAtRef = useRef(0)
  useEffect(() => {
    const delay = streaming
      ? Math.max(0, STREAM_BATCH_MS - (Date.now() - lastAppliedAtRef.current))
      : TYPING_DEBOUNCE_MS
    const timer = setTimeout(() => {
      lastAppliedAtRef.current = Date.now()
      setPaced(value)
    }, delay)
    return () => clearTimeout(timer)
  }, [value, streaming])
  return paced
}

const HtmlPreview = memo(function HtmlPreview({
  content,
  isStreaming,
  workspaceId,
  fileId,
  fileKey,
}: {
  content: string
  isStreaming?: boolean
  workspaceId?: string
  fileId?: string
  fileKey?: string
}) {
  const { resolvedTheme } = useTheme()
  const pacedContent = usePacedValue(content, isStreaming === true)
  // A SAVED sim page prefers the server-compiled document — the pptx/docx
  // model: the serve route resolves chart references (reading a table's
  // CURRENT rows under the viewer's authorization) and inlines the chart
  // runtime, and reopening/refocusing refetches, so the page recompiles on
  // reload. While it loads — and always while streaming/editing — the client
  // compile below stands in, with chart figures as placeholders.
  const isSavedPage =
    Boolean(fileId && fileKey && workspaceId) && isStreaming !== true && isSimPageSource(content)
  const served = useWorkspaceFileBinary(workspaceId ?? '', fileId ?? '', fileKey ?? '', {
    enabled: isSavedPage,
  })
  const servedHtml = useMemo(
    () => (isSavedPage && served.data ? new TextDecoder().decode(served.data) : null),
    [isSavedPage, served.data]
  )
  const builtContent = buildHtmlPreviewDocument(
    servedHtml ?? pacedContent,
    resolvedTheme === 'dark' ? 'dark' : 'light',
    workspaceId
  )
  // AFTER the build: workspace image srcs (/api/files/view/…) only exist in
  // the COMPILED document — the raw source says sim:file/… — so substituting
  // the host-fetched data: URIs must run on the built output, or the
  // sandboxed (cookie-less) frame 401s every image.
  const wrappedContent = useInlinedPreviewImages(builtContent)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const hasBlockedContent = useHtmlFrameMessages({ iframeRef, documentHtml: wrappedContent })

  const containerRef = useRef<HTMLDivElement>(null)
  const [isRenderable, setIsRenderable] = useState(false)
  const [resumeNonce, setResumeNonce] = useState(0)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    /** Never unset: a panel collapsed to zero width keeps its frame, and the reader's place in it. */
    const updateRenderability = (width: number, height: number) => {
      if (width > 0 && height > 0) setIsRenderable(true)
    }

    const initialRect = container.getBoundingClientRect()
    updateRenderability(initialRect.width, initialRect.height)

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      updateRenderability(entry.contentRect.width, entry.contentRect.height)
    })
    observer.observe(container)

    return () => observer.disconnect()
  }, [])

  /**
   * A browser can drop a hidden tab's frame, leaving it blank on return. Only a frame that no
   * longer answers is remounted, since a remount loses the reader's place.
   */
  useEffect(() => {
    let replyTimer: ReturnType<typeof setTimeout> | undefined

    const handleVisibilityChange = () => {
      clearTimeout(replyTimer)
      const frameWindow = iframeRef.current?.contentWindow
      if (document.visibilityState !== 'visible' || !frameWindow) return
      frameWindow.postMessage({ __simPagePing: true }, '*')
      replyTimer = setTimeout(() => setResumeNonce((nonce) => nonce + 1), FRAME_REPLY_TIMEOUT_MS)
    }

    const handleFrameReply = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as { __simPageAlive?: unknown } | null
      if (data?.__simPageAlive === true) clearTimeout(replyTimer)
    }

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        clearTimeout(replyTimer)
        setResumeNonce((nonce) => nonce + 1)
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('message', handleFrameReply)
    window.addEventListener('pageshow', handlePageShow)

    return () => {
      clearTimeout(replyTimer)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('message', handleFrameReply)
      window.removeEventListener('pageshow', handlePageShow)
    }
  }, [])

  return (
    <div ref={containerRef} className='flex min-h-0 flex-1 flex-col overflow-hidden'>
      {hasBlockedContent && !isStreaming && (
        <PreviewNotice>
          Previews block content from other sites. Some parts may be missing
        </PreviewNotice>
      )}
      {isRenderable && (
        <iframe
          ref={iframeRef}
          key={resumeNonce}
          srcDoc={wrappedContent}
          /* No clipboard-write delegation: this frame also renders untrusted
             raw HTML uploads, and a permissions-policy grant would let their
             inline scripts replace the viewer's clipboard without a gesture.
             The shell's copy buttons use the selection-command fallback,
             which works in the sandbox but only on a real user click. */
          sandbox='allow-scripts'
          referrerPolicy='no-referrer'
          title='HTML preview'
          className='min-h-0 w-full flex-1 border-0 bg-[var(--surface-2)]'
        />
      )}
    </div>
  )
})

function SvgPreview({ content }: { content: string }) {
  const [blobUrl, setBlobUrl] = useState('')
  const [failedUrl, setFailedUrl] = useState('')

  useEffect(() => {
    const url = URL.createObjectURL(new Blob([content], { type: 'image/svg+xml' }))
    setBlobUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [content])

  if (blobUrl && blobUrl === failedUrl) {
    return <PreviewError label='SVG' error="This file is empty or isn't a valid SVG" />
  }

  return (
    <ZoomablePreview className='min-h-0 flex-1' contentClassName='size-full'>
      {blobUrl && (
        <img
          src={blobUrl}
          alt='SVG preview'
          className={cn('max-h-full max-w-full object-contain select-none', TRANSPARENCY_GRID)}
          draggable={false}
          onError={() => setFailedUrl(blobUrl)}
        />
      )}
    </ZoomablePreview>
  )
}

function MermaidFilePreview({ content, isStreaming }: { content: string; isStreaming?: boolean }) {
  const { svg, error, isRendering, renderKey } = useMermaidRender(content, Boolean(isStreaming))
  return (
    <div className='min-h-0 flex-1 overflow-auto p-6'>
      {error ? (
        <MermaidSourcePreview definition={content} isRendering={false} error={error} />
      ) : svg ? (
        <ZoomablePreview className='h-full rounded-lg' initialScale='fit' resetKey={renderKey}>
          <div dangerouslySetInnerHTML={{ __html: svg }} />
        </ZoomablePreview>
      ) : isStreaming ? (
        <MermaidSourcePreview definition={content} isRendering={isRendering} />
      ) : (
        <PreviewLoadingFrame className='h-full' />
      )}
    </div>
  )
}

const CsvPreview = memo(function CsvPreview({
  content,
  workspaceId,
  file,
  readOnly,
}: {
  content: string
  workspaceId: string
  file: CsvImportFileDescriptor
  readOnly?: boolean
}) {
  const { parse, error: loadError } = useCsvParse()
  const parsed = useMemo(() => {
    if (!parse) return null
    try {
      return { records: readCsvPreviewRecords(parse, content), error: null }
    } catch (err) {
      // The parser's code, not its message: the message quotes the file's contents.
      logger.warn('CSV preview parse failed', {
        code: err instanceof Error && 'code' in err ? err.code : undefined,
      })
      return { records: [], error: previewFailureReason(err) }
    }
  }, [parse, content])

  const error = loadError ?? parsed?.error
  if (error) return <PreviewError label='CSV' error={error} />
  if (!parsed) return <PreviewLoadingFrame className='min-h-0 flex-1' />

  return (
    <CsvGridPreview
      records={parsed.records}
      workspaceId={workspaceId}
      file={file}
      readOnly={readOnly}
    />
  )
})
