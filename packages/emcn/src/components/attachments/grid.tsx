import styles from '#emcn/components/attachments/attachments.module.css'
import { type AttachmentItem, AttachmentTile } from '#emcn/components/attachments/tile'
import { ScrollArea } from '#emcn/components/scroll-area/scroll-area'

interface AttachmentGridProps {
  label: string
  attachments: readonly AttachmentItem[]
  /**
   * `list` flows the buttons onto new lines, as a sent message's attachments do; `row` keeps them
   * on one line that scrolls sideways, as the composer's do above its draft (L531).
   */
  layout?: 'row' | 'list'
  onPreview?: (id: string) => void
  onRemove?: (id: string) => void
}

export function AttachmentGrid({
  label,
  attachments,
  onPreview,
  onRemove,
  layout = 'list',
}: AttachmentGridProps) {
  const content = (
    <ul className={styles.attachmentItems} aria-label={label}>
      {attachments.map((item) => (
        <AttachmentTile key={item.id} item={item} onPreview={onPreview} onRemove={onRemove} />
      ))}
    </ul>
  )
  return layout === 'row' ? (
    <ScrollArea label={label} axis='horizontal' hideScrollbar>
      {content}
    </ScrollArea>
  ) : (
    content
  )
}
