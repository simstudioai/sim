'use client'

import { useState } from 'react'
import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'
import { toast } from '@/lib/toast/sink'
import { saveBlob } from '@/lib/uploads/client/download'
import { tryInferContextFromKey } from '@/lib/uploads/utils/file'
import type { ReplyFile } from '@/app/(product)/_lib/data/models/chat'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { openLinkInNewTab } from '@/app/(product)/_lib/shared/row-links'

const logger = createLogger('ReplyFiles')

/** Leaves the browser time to take one download before the next starts. */
const BETWEEN_DOWNLOADS_MS = 150

/** The file's host does not allow a read from this page, so only a navigation can download it. */
class DirectDownloadRequiredError extends Error {
  constructor(readonly url: string) {
    super('This file must be downloaded directly in the browser.')
  }
}

function externalUrl(file: ReplyFile): string | null {
  const url = file.url?.trim()
  return url && isSafeHttpUrl(url) ? url : null
}

async function fetchExternalFile(url: string): Promise<Response> {
  try {
    // boundary-raw-fetch: external binary download from an already validated HTTP URL
    return await fetch(url, { cache: 'no-store' })
  } catch {
    throw new DirectDownloadRequiredError(url)
  }
}

/** Decoded in place, since the page's `connect-src` does not allow fetching a data URL. */
function decodeFile(base64: string, type: string): Blob {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
  return new Blob([bytes], { type })
}

/** Where a returned picture shows from. */
export function replyFilePreview(file: ReplyFile): string {
  if (file.base64) return `data:${file.type};base64,${file.base64}`
  return (
    externalUrl(file) ??
    `/api/files/serve/${encodeURIComponent(file.key)}?context=${file.context || 'execution'}`
  )
}

/**
 * Saves a file a reply returned. A stored one goes through the serve route, which checks access on
 * each click; a visitor it turns away may still hold the file's own URL, which the reply carried.
 */
export async function downloadReplyFile(file: ReplyFile): Promise<void> {
  if (file.base64) {
    saveBlob(decodeFile(file.base64, file.type), file.name)
    return
  }
  const context = tryInferContextFromKey(file.key)
  const external = externalUrl(file)
  let response: Response
  if (context !== null) {
    // boundary-raw-fetch: binary file download through the authorized serve route
    response = await fetch(
      `/api/files/serve/${encodeURIComponent(file.key)}?context=${encodeURIComponent(context)}`,
      { cache: 'no-store' }
    )
    if (response.status === 401 && external) {
      await response.body?.cancel()
      response = await fetchExternalFile(external)
    }
  } else if (external) {
    response = await fetchExternalFile(external)
  } else {
    throw new Error('File has no download URL')
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('File download was refused')
  }
  saveBlob(await response.blob(), file.name)
}

/** Downloads a reply's files, one or all of them, and says so when one cannot be saved. */
export function useReplyDownloads() {
  const [downloading, setDownloading] = useState(false)

  async function run(work: () => Promise<void>) {
    if (downloading) return
    setDownloading(true)
    try {
      await work()
    } finally {
      setDownloading(false)
    }
  }

  async function saveOne(file: ReplyFile) {
    try {
      await downloadReplyFile(file)
    } catch (error) {
      logger.error('Failed to download a returned file', { fileId: file.id, error })
      if (error instanceof DirectDownloadRequiredError)
        toast.error('Failed to download this file', {
          description: 'Open it in a new tab to download it there.',
          action: { label: 'Open file', onClick: () => openLinkInNewTab(error.url) },
        })
      else
        toast.error('Failed to download this file', {
          description: 'Try again or request a new copy.',
        })
    }
  }

  async function saveAll(files: readonly ReplyFile[]) {
    let failed = 0
    for (const [index, file] of files.entries()) {
      if (index > 0) await sleep(BETWEEN_DOWNLOADS_MS)
      try {
        await downloadReplyFile(file)
      } catch (error) {
        logger.error('Failed to download a returned file', { fileId: file.id, error })
        failed++
      }
    }
    if (failed > 0)
      toast.error(`Failed to download ${plural(failed, 'file')}`, {
        description: 'Try downloading them one at a time.',
      })
  }

  return {
    downloading,
    download: (file: ReplyFile) => void run(() => saveOne(file)),
    downloadAll: (files: readonly ReplyFile[]) => void run(() => saveAll(files)),
  }
}
