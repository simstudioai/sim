'use client'

import styles from '#emcn/components/attachments/attachments.module.css'
import { useFileUrl } from '#emcn/components/attachments/use-file-url'
import { Button, type ButtonIcon } from '#emcn/components/button/button'

export type AttachmentItem = {
  id: string
  name: string
  description: string
  previewFile?: File
  /** Still uploading, which the button's indicator shows. */
  uploading?: boolean
} & (
  | { kind: 'image'; preview?: string }
  | { kind: 'paste' | 'pdf' }
  /** An attached resource, marked as its reference tag is. */
  | { kind: 'reference'; mark: ButtonIcon }
)

interface AttachmentTileProps {
  item: AttachmentItem
  onPreview?: (id: string) => void
  onRemove?: (id: string) => void
}

/**
 * One attachment as a wrap button (docs/platform-brief.md L531): its image or file glyph, then its
 * name, shortened by the button's own width; hovering turns the glyph into its remove ×.
 */
export function AttachmentTile({ item, onPreview, onRemove }: AttachmentTileProps) {
  const local = useFileUrl(item.kind === 'image' ? item.previewFile : undefined)
  const image = item.kind === 'image' ? (item.preview ?? local) : undefined
  const icon: ButtonIcon = image
    ? { avatar: item.name, src: image, organization: true }
    : item.kind === 'reference'
      ? item.mark
      : item.kind === 'paste'
        ? 'I075'
        : 'I015'
  return (
    <li className={styles.attachmentItem}>
      <Button
        iconLeft={icon}
        indicator={item.uploading ? 'loading' : undefined}
        aria-label={onPreview ? `Preview ${item.name}` : undefined}
        onClick={onPreview && (() => onPreview(item.id))}
        onRemove={onRemove && (() => onRemove(item.id))}
      >
        {item.name}
      </Button>
    </li>
  )
}
