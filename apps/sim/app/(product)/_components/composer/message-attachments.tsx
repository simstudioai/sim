'use client'

import { useEffect, useState } from 'react'
import { AttachmentGrid } from '@sim/emcn/attachments'
import { FileThumbnail } from '@sim/emcn/attachments/file-thumbnail'
import type { AttachmentItem } from '@sim/emcn/attachments/tile'
import { useFileUrl } from '@sim/emcn/attachments/use-file-url'
import { OverlayDialog } from '@sim/emcn/modal/overlay-dialog'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import styles from '@/app/(product)/_components/composer/composer.module.css'
import { selectedOptions } from '@/app/(product)/_components/composer/reference-options'
import type { ChatAttachment } from '@/app/(product)/_lib/data/models/composer'

/** Each attachment as the attachment owner draws it; a resource keeps its reference tag's mark. */
function attachmentItems(items: readonly ChatAttachment[]): AttachmentItem[] {
  const references = new Map(
    selectedOptions(items, []).map(({ item, attachmentId }) => [attachmentId, item])
  )
  return items.map((item) => {
    const base = {
      id: item.id,
      name: item.name,
      description: item.metadata,
      previewFile: item.file,
      uploading: item.uploading,
    }
    const reference = references.get(item.id)
    if (reference)
      return {
        ...base,
        kind: 'reference',
        mark: reference.providerId ? { providerId: reference.providerId } : reference.icon,
      }
    if (item.kind === 'image') return { ...base, kind: 'image', preview: item.source }
    return { ...base, kind: item.kind === 'text' ? 'paste' : 'pdf' }
  })
}

interface MessageAttachmentsProps {
  items: readonly ChatAttachment[]
  onRemove?: (id: string) => void
  /** `row` scrolls one line above the draft; `list` flows onto new lines beside a sent message. */
  layout: 'row' | 'list'
}

export function MessageAttachments({ items, onRemove, layout }: MessageAttachmentsProps) {
  const [preview, setPreview] = useState<ChatAttachment | null>(null)
  if (!items.length) return null
  return (
    <>
      <AttachmentGrid
        label='Attachments'
        attachments={attachmentItems(items)}
        layout={layout}
        onPreview={(id) => setPreview(items.find((item) => item.id === id) ?? null)}
        onRemove={onRemove}
      />
      <OverlayDialog
        open={preview !== null}
        title={preview?.name ?? 'Attachment'}
        description={preview?.metadata}
        onClose={() => setPreview(null)}
      >
        {preview && <AttachmentPreview key={preview.id} item={preview} />}
      </OverlayDialog>
    </>
  )
}

interface AttachmentPreviewProps {
  item: ChatAttachment
}
function AttachmentPreview({ item }: AttachmentPreviewProps) {
  const preview = useScrollEdges<HTMLDivElement>()
  const local = useFileUrl(item.file)
  const source = item.source ?? local
  const [text, setText] = useState(item.content)
  useEffect(() => {
    if (item.kind !== 'text' || !item.file) return
    let active = true
    item.file
      .slice(0, 100_000)
      .text()
      .then(
        (content) => {
          if (active) setText(content)
        },
        () => {
          if (active) setText('The file could not be read.')
        }
      )
    return () => {
      active = false
    }
  }, [item])
  return (
    <div ref={preview} className={styles.preview}>
      {item.kind === 'image' && source ? (
        <FileThumbnail src={item.source} file={item.file} alt={item.name} />
      ) : item.file?.type === 'application/pdf' && source ? (
        <object data={source} type='application/pdf' aria-label={item.name}>
          <a href={source} download={item.name}>
            Download file
          </a>
        </object>
      ) : (
        <>
          <p>{text ?? item.name}</p>
          {item.file && source && (
            <a href={source} download={item.name}>
              Download file
            </a>
          )}
        </>
      )}
    </div>
  )
}
