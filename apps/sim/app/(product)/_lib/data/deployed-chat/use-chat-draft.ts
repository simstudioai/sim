'use client'

import { useState } from 'react'
import { generateId } from '@sim/utils/id'
import { useFileDrop } from '@/components/mothership-chat/user-input/hooks/use-file-drop'
import { MAX_CHAT_FILES } from '@/lib/api/contracts/chats'
import { toast } from '@/lib/toast/sink'
import { resolveFileType } from '@/lib/uploads/utils/file'
import { formatFileSize } from '@/lib/uploads/utils/file-size'
import { CHAT_ACCEPT_ATTRIBUTE } from '@/lib/uploads/utils/validation'
import { CHAT_MAX_ATTACHMENT_BYTES } from '@/app/(product)/_lib/data/deployed-chat/constants'
import type {
  ChatAttachment,
  ComposerController,
  ComposerDraft,
} from '@/app/(product)/_lib/data/models/composer'
import { attachmentKind } from '@/app/(product)/_lib/shared/attachment-kind'

/** A deployed chat's draft: words and files alone, since a visitor has nothing in Sim to name. */
export interface DeployedChatDraft
  extends Pick<
    ComposerController,
    'draft' | 'setText' | 'addFiles' | 'removeAttachment' | 'clear' | 'restore' | 'drop' | 'accept'
  > {
  /** Returns a message nobody received, unless the visitor has started on the next one. */
  putBack: (draft: ComposerDraft) => void
}

const EMPTY_DRAFT: ComposerDraft = { text: '', attachments: [] }

/** Adds each file the message still has room for, and says why it left one out. */
function withFiles(attachments: ChatAttachment[], files: readonly File[]): ChatAttachment[] {
  const next = [...attachments]
  let total = next.reduce((bytes, { file }) => bytes + (file?.size ?? 0), 0)
  for (const file of files) {
    if (next.length >= MAX_CHAT_FILES) {
      toast.error(`You can attach up to ${MAX_CHAT_FILES} files`)
      break
    }
    if (file.size === 0) {
      toast.error(`${file.name} is empty`)
      continue
    }
    if (next.some((item) => item.file?.name === file.name && item.file.size === file.size)) {
      toast.error(`${file.name} is already attached`)
      continue
    }
    if (total + file.size > CHAT_MAX_ATTACHMENT_BYTES) {
      toast.error(`${file.name} is too large`, {
        description: `A message can carry up to ${formatFileSize(CHAT_MAX_ATTACHMENT_BYTES)} of files.`,
      })
      continue
    }
    total += file.size
    next.push({
      id: generateId(),
      name: file.name,
      metadata: formatFileSize(file.size, { includeBytes: true }),
      kind: attachmentKind(resolveFileType(file)),
      file,
    })
  }
  return next
}

export function useChatDraft(): DeployedChatDraft {
  const [draft, setDraft] = useState(EMPTY_DRAFT)

  const addFiles = (files: File[]) =>
    setDraft({ ...draft, attachments: withFiles(draft.attachments, files) })
  const drop = useFileDrop({ processFiles: async (files) => addFiles(Array.from(files)) })

  return {
    draft,
    setText: (text) => setDraft((current) => ({ ...current, text })),
    addFiles,
    removeAttachment: (id) =>
      setDraft((current) => ({
        ...current,
        attachments: current.attachments.filter((item) => item.id !== id),
      })),
    clear: () => setDraft(EMPTY_DRAFT),
    restore: setDraft,
    putBack: (sent) =>
      setDraft((current) => ({
        text: current.text || sent.text,
        attachments: current.attachments.length ? current.attachments : sent.attachments,
      })),
    accept: CHAT_ACCEPT_ATTRIBUTE,
    drop: {
      dragging: drop.isDragging,
      onDragEnter: drop.handleDragEnter,
      onDragOver: drop.handleDragOver,
      onDragLeave: drop.handleDragLeave,
      onDrop: drop.handleDrop,
    },
  }
}
