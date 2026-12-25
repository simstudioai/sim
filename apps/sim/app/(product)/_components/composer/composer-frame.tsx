import type { PointerEventHandler, ReactNode } from 'react'
import { Button } from '@sim/emcn/button'
import styles from '@/app/(product)/_components/composer/composer.module.css'
import { MessageAttachments } from '@/app/(product)/_components/composer/message-attachments'
import type { ChatAttachment, ComposerController } from '@/app/(product)/_lib/data/models/composer'

interface ComposerFrameProps {
  /** The draft's attachments, on one line above its text. */
  attachments: readonly ChatAttachment[]
  onRemoveAttachment: (id: string) => void
  drop?: ComposerController['drop']
  /** The draft is held for a moment before it sends. */
  busy?: boolean
  onPointerDown?: PointerEventHandler<HTMLDivElement>
  /** The draft's field, with whatever opens from it. */
  children: ReactNode
  /** The toolbar's left: what the draft can attach or call. */
  leading: ReactNode
  /** The toolbar's right, before Send. */
  trailing?: ReactNode
  sendDisabled: boolean
  onSend: () => void
  /** Present while a response runs, when Stop takes Send's place. */
  onStop?: () => void
}

/**
 * The user input's surface (docs/platform-brief.md L285–305), shared by every chat's composer: the
 * draft over one toolbar of round buttons. Only Send, and the Stop in its place, is primary.
 */
export function ComposerFrame({
  attachments,
  onRemoveAttachment,
  drop,
  busy,
  onPointerDown,
  children,
  leading,
  trailing,
  sendDisabled,
  onSend,
  onStop,
}: ComposerFrameProps) {
  return (
    <div
      className={styles.composer}
      data-composer=''
      data-dragging={drop?.dragging || undefined}
      aria-busy={busy || undefined}
      onPointerDown={onPointerDown}
      onDragEnter={drop?.onDragEnter}
      onDragOver={drop?.onDragOver}
      onDragLeave={drop?.onDragLeave}
      onDrop={drop?.onDrop}
    >
      <MessageAttachments items={attachments} onRemove={onRemoveAttachment} layout='row' />
      {children}
      <div className={styles.toolbar}>
        <div className={styles.actions}>{leading}</div>
        <div className={styles.actions}>
          {trailing}
          {onStop ? (
            <Button
              label='Stop response'
              iconLeft='I035'
              variant='primary'
              shape='round'
              onClick={onStop}
            />
          ) : (
            <Button
              label='Send message'
              iconLeft='I023'
              variant='primary'
              shape='round'
              disabled={sendDisabled}
              onClick={onSend}
            />
          )}
        </div>
      </div>
    </div>
  )
}
