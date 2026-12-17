'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { extractImgSrcs, replaceImgSrcs } from '@/lib/uploads/utils/embedded-image-ref'
import { useFileContentSource } from '@/hooks/use-file-content-source'

const logger = createLogger('InlinedPreviewImages')

/** A bare image media type; anything else must not reach the document inside a `data:` URI. */
const IMAGE_TYPE_RE = /^image\/[a-z0-9.+-]+$/

const MAX_REQUESTS = 3

/** Kept short: an image that lands late reloads the frame, which loses the reader's place. */
const RETRY_DELAY = { baseMs: 500, maxMs: 4_000 }

/**
 * The sandboxed frame carries no cookies, so a workspace image embedded in an
 * HTML preview (`/api/files/view/<id>`, what `![alt](sim:file/<id>)` compiles
 * to) would not load inside it. The host fetches each `<img>` through the
 * content source's scoped inline route — workspace-scoped in the app,
 * token-scoped on a share page — and hands the frame `data:` URIs, which the
 * preview CSP allows. Only references the content source resolves to a file it
 * owns are fetched, the request is built from the parsed reference rather than
 * the document's text, and only image responses are inlined.
 */
export function useInlinedPreviewImages(content: string): string {
  const { resolveImageSrc } = useFileContentSource()
  const [inlined, setInlined] = useState<ReadonlyMap<string, string>>(new Map())
  const downloadsRef = useRef<{ controller: AbortController; requested: Set<string> } | null>(null)

  const inlineUrls = useMemo(() => {
    const urls = new Map<string, string>()
    for (const src of extractImgSrcs(content)) {
      const url = resolveImageSrc(src)
      if (url && url !== src) urls.set(src, url)
    }
    return urls
  }, [content, resolveImageSrc])

  useEffect(() => {
    const controller = new AbortController()
    downloadsRef.current = { controller, requested: new Set() }
    return () => controller.abort()
  }, [])

  /** Downloads outlive a content change, so a slow image still lands while a page streams in. */
  useEffect(() => {
    if (!downloadsRef.current) return
    const { controller, requested } = downloadsRef.current
    const { signal } = controller
    for (const url of new Set(inlineUrls.values())) {
      if (requested.has(url)) continue
      requested.add(url)
      fetchImageAsDataUri(url, signal).then(
        (dataUri) => {
          if (signal.aborted || !dataUri) return
          setInlined((previous) => new Map(previous).set(url, dataUri))
        },
        (error: unknown) => {
          if (signal.aborted) return
          requested.delete(url)
          logger.warn('Preview image could not be loaded', { error: toError(error).message })
        }
      )
    }
  }, [inlineUrls])

  return useMemo(
    () =>
      replaceImgSrcs(content, (src) => {
        const url = inlineUrls.get(src)
        return url ? inlined.get(url) : undefined
      }),
    [content, inlineUrls, inlined]
  )
}

/**
 * The image at `url`, or `null` when the server refuses it or it is not an image. Throws on a
 * temporary failure: the network, or a rate limit or server error that outlasts the retries.
 */
async function fetchImageAsDataUri(url: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetchWithRetry(url, signal)
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  if (!response.ok || !IMAGE_TYPE_RE.test(type)) return null
  return readAsDataUri(new Blob([await response.blob()], { type }))
}

/** Retries a rate limit or server error, unless the server asks for a longer wait than is useful. */
async function fetchWithRetry(url: string, signal: AbortSignal): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    // boundary-raw-fetch: binary image bytes for the cookie-less sandboxed preview
    const response = await fetch(url, { signal })
    if (response.status !== 429 && response.status < 500) return response

    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
    if (attempt === MAX_REQUESTS || (retryAfterMs ?? 0) > RETRY_DELAY.maxMs) {
      throw new Error(`Image request failed with status ${response.status}`)
    }
    await interruptibleSleep(backoffWithJitter(attempt, retryAfterMs, RETRY_DELAY), signal)
  }
}

/**
 * `data:` URIs rather than blob: URLs: blob URLs are origin-bound and the
 * sandboxed frame's origin is opaque, so Chromium refuses to render a
 * parent-origin blob inside it.
 */
function readAsDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Image could not be read'))
    reader.onerror = () => reject(reader.error ?? new Error('Image could not be read'))
    reader.readAsDataURL(blob)
  })
}
