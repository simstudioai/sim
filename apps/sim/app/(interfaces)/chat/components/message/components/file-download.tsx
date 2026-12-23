'use client'

import { useState } from 'react'
import { Button, cn, Download, focusRingClass, Spinner } from '@sim/emcn'
import { DefaultFileIcon, Music } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import {
  ATTACHMENT_CARD_CLASS,
  AttachmentCardContent,
  describeAttachment,
} from '@/components/chat/attachment-card'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'
import { saveBlob } from '@/lib/uploads/client/download'
import { tryInferContextFromKey } from '@/lib/uploads/utils/file'
import type { ChatFile } from '@/app/(interfaces)/chat/components/message/message'

const logger = createLogger('ChatFileDownload')

interface ChatFileDownloadProps {
  file: ChatFile
}

interface ChatFileDownloadAllProps {
  files: ChatFile[]
}

class DirectDownloadRequiredError extends Error {
  constructor(readonly url: string) {
    super('This file must be downloaded directly in the browser.')
  }
}

async function fetchExternalFile(url: string): Promise<Response> {
  try {
    // boundary-raw-fetch: external binary download from an already validated HTTP URL
    return await fetch(url, { cache: 'no-store' })
  } catch {
    /** A navigation can download external files whose hosts do not allow CORS reads. */
    throw new DirectDownloadRequiredError(url)
  }
}

function isAudioFile(mimeType: string, filename: string): boolean {
  const audioMimeTypes = [
    'audio/mpeg',
    'audio/wav',
    'audio/mp3',
    'audio/ogg',
    'audio/webm',
    'audio/aac',
    'audio/flac',
  ]
  const audioExtensions = ['mp3', 'wav', 'ogg', 'webm', 'aac', 'flac', 'm4a']
  const extension = filename.split('.').pop()?.toLowerCase()

  return (
    audioMimeTypes.some((t) => mimeType.includes(t)) ||
    (extension ? audioExtensions.includes(extension) : false)
  )
}

function isImageFile(mimeType: string): boolean {
  return mimeType.startsWith('image/')
}

function getExternalFileUrl(file: ChatFile): string | null {
  const url = file.url?.trim()
  return url && isSafeHttpUrl(url) ? url : null
}

function getFileUrl(file: ChatFile): string {
  if (file.base64) return `data:${file.type};base64,${file.base64}`
  return (
    getExternalFileUrl(file) ??
    `/api/files/serve/${encodeURIComponent(file.key)}?context=${file.context || 'execution'}`
  )
}

async function triggerDownload(file: ChatFile): Promise<void> {
  if (file.base64) {
    /** Decoding locally avoids a data-URL fetch, which connect-src does not allow. */
    const decoded = atob(file.base64)
    const bytes = new Uint8Array(decoded.length)
    for (let index = 0; index < decoded.length; index++) {
      bytes[index] = decoded.charCodeAt(index)
    }
    saveBlob(new Blob([bytes], { type: file.type }), file.name)
    return
  }

  const storageContext = tryInferContextFromKey(file.key)
  const hasStorageKey = storageContext !== null
  const externalUrl = getExternalFileUrl(file)
  const url = hasStorageKey
    ? `/api/files/serve/${encodeURIComponent(file.key)}?context=${encodeURIComponent(storageContext)}`
    : externalUrl
  if (!url) throw new Error('File has no download URL')

  /** The same serve route as execution logs resolves current storage access on each click. */
  let response: Response
  if (hasStorageKey) {
    // boundary-raw-fetch: binary file download through the authorized serve route
    response = await fetch(url, { cache: 'no-store' })
  } else {
    response = await fetchExternalFile(url)
  }
  if (hasStorageKey && response.status === 401 && externalUrl) {
    await response.body?.cancel()
    /** Public chat visitors may only have the file access already delivered in the response. */
    response = await fetchExternalFile(externalUrl)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error("Couldn't download this file. Try again or request a new copy.")
  }

  saveBlob(await response.blob(), file.name)
}

export function ChatFileDownload({ file }: ChatFileDownloadProps) {
  const [isDownloading, setIsDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<{ directUrl?: string } | null>(null)
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null)
  const fileUrl = getFileUrl(file)

  const handleDownload = async () => {
    if (isDownloading) return

    setIsDownloading(true)
    setDownloadError(null)

    try {
      logger.info(`Initiating download for file: ${file.name}`)
      await triggerDownload(file)
    } catch (error) {
      logger.error(`Failed to download file ${file.name}:`, error)
      setDownloadError(error instanceof DirectDownloadRequiredError ? { directUrl: error.url } : {})
    } finally {
      setIsDownloading(false)
    }
  }

  const icon = isAudioFile(file.type, file.name)
    ? Music
    : isImageFile(file.type)
      ? DefaultFileIcon
      : getDocumentIcon(file.type, file.name)

  return (
    <div className='flex max-w-full flex-col items-start gap-2'>
      {isImageFile(file.type) && failedPreviewUrl !== fileUrl && (
        <img
          src={fileUrl}
          alt={file.name}
          loading='lazy'
          className='max-h-120 max-w-full rounded-lg object-contain outline outline-1 -outline-offset-1 outline-[var(--border)]'
          onError={() => setFailedPreviewUrl(fileUrl)}
        />
      )}
      <button
        type='button'
        aria-label={`Download ${file.name}`}
        onClick={handleDownload}
        disabled={isDownloading}
        className={cn(
          ATTACHMENT_CARD_CLASS,
          'group cursor-pointer disabled:cursor-default hover-hover:tint-hover',
          focusRingClass
        )}
      >
        <AttachmentCardContent
          icon={icon}
          name={file.name}
          meta={describeAttachment(file.name, file.size)}
        />
        <span className='flex size-4 shrink-0 items-center justify-center text-[var(--text-icon)]'>
          {isDownloading ? (
            <Spinner />
          ) : (
            <Download className='size-4 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100' />
          )}
        </span>
      </button>
      {downloadError && (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          {downloadError.directUrl ? (
            <>
              Couldn't download automatically.{' '}
              <a
                href={downloadError.directUrl}
                download={file.name}
                target='_blank'
                rel='noopener noreferrer'
                className='underline'
              >
                Download directly
              </a>
            </>
          ) : (
            "Couldn't download this file. Try again or request a new copy."
          )}
        </p>
      )}
    </div>
  )
}

export function ChatFileDownloadAll({ files }: ChatFileDownloadAllProps) {
  const [isDownloading, setIsDownloading] = useState(false)
  const [failedCount, setFailedCount] = useState(0)

  if (!files || files.length === 0) return null

  const handleDownloadAll = async () => {
    if (isDownloading) return

    setIsDownloading(true)
    setFailedCount(0)
    let failures = 0

    try {
      logger.info(`Initiating download for ${files.length} files`)

      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        try {
          await triggerDownload(file)
          logger.info(`Downloaded file ${i + 1}/${files.length}: ${file.name}`)

          if (i < files.length - 1) {
            await sleep(150)
          }
        } catch (error) {
          logger.error(`Failed to download file ${file.name}:`, error)
          failures++
        }
      }
    } finally {
      setFailedCount(failures)
      setIsDownloading(false)
    }
  }

  return (
    <div className='flex flex-col items-start gap-2'>
      <Button
        type='button'
        aria-label='Download all files'
        variant='quiet'
        onClick={handleDownloadAll}
        size='icon'
        disabled={isDownloading}
        className='pointer-coarse:size-11'
      >
        {isDownloading ? <Spinner /> : <Download className='size-4' />}
      </Button>
      {failedCount > 0 && (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          Couldn't download {failedCount} {failedCount === 1 ? 'file' : 'files'}. Try downloading
          them individually.
        </p>
      )}
    </div>
  )
}
