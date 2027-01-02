'use client'

import type React from 'react'
import { useRef, useState } from 'react'
import { ComposerSubmitButton, isImeKeyEvent, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { AttachedFilesList } from '@/components/chat/attached-files-list'
import {
  ComposerAttachChip,
  ComposerFrame,
  ComposerTextarea,
  ComposerToolbar,
} from '@/components/chat/composer'
import { MAX_CHAT_FILES } from '@/lib/api/contracts/chats'
import { formatFileSize, resolveFileType } from '@/lib/uploads/utils/file'
import { CHAT_ACCEPT_ATTRIBUTE, validateAttachmentFileType } from '@/lib/uploads/utils/validation'
import { CHAT_MAX_ATTACHMENT_BYTES } from '@/app/(interfaces)/chat/constants'
import { readFileAsDataUrl } from '@/app/(interfaces)/chat/utils'
import { useChatInputFocus } from '@/hooks/use-chat-input-focus'
import { isTouchMobileViewport } from '@/hooks/use-is-mobile'

const logger = createLogger('ChatInput')

interface AttachedFile {
  id: string
  name: string
  size: number
  type: string
  file: File
  dataUrl?: string
}

function isFileDrag(event: React.DragEvent) {
  return event.dataTransfer.types.includes('Files')
}

/**
 * The deployed chat's composer: the shared composer frame, editor and toolbar over this chat's own
 * data layer (files read as data URLs, no mentions). Files come from the `+`, a drop or a paste,
 * and can be added while an answer streams, ready for the next message.
 */
export const ChatInput: React.FC<{
  /** Resolves to false when the message was not sent, which puts it back in the input. */
  onSubmit?: (value: string, files?: AttachedFile[]) => Promise<boolean>
  /** A message is being sent or answered, so another can't be sent yet. */
  isBusy?: boolean
  onStopStreaming?: () => void
}> = ({ onSubmit, isBusy = false, onStopStreaming }) => {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [inputValue, setInputValue] = useState('')
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([])
  const [dragCounter, setDragCounter] = useState(0)
  useChatInputFocus({ textareaRef })

  const loadPreview = async ({ id, file }: AttachedFile) => {
    try {
      const dataUrl = await readFileAsDataUrl(file)
      setAttachedFiles((prev) => prev.map((f) => (f.id === id ? { ...f, dataUrl } : f)))
    } catch (error) {
      logger.error('File read failed', { errorName: toError(error).name })
    }
  }

  const addFiles = (offered: FileList | null) => {
    if (!offered || offered.length === 0) return

    const newFiles: AttachedFile[] = []
    const errors: string[] = []
    let totalSize = attachedFiles.reduce((total, file) => total + file.size, 0)

    for (const file of Array.from(offered)) {
      if (attachedFiles.length + newFiles.length >= MAX_CHAT_FILES) {
        errors.push(`Max ${MAX_CHAT_FILES} files`)
        break
      }

      if (validateAttachmentFileType(file.name)) {
        errors.push(`${file.name} isn't a supported file type`)
        continue
      }

      if (file.size === 0) {
        errors.push(`${file.name} is empty`)
        continue
      }

      const isDuplicate = attachedFiles.some(
        (existing) => existing.name === file.name && existing.size === file.size
      )
      if (isDuplicate) {
        errors.push(`${file.name} is already attached`)
        continue
      }

      if (totalSize + file.size > CHAT_MAX_ATTACHMENT_BYTES) {
        errors.push(
          `${file.name} doesn't fit (max ${formatFileSize(CHAT_MAX_ATTACHMENT_BYTES)} in total)`
        )
        continue
      }
      totalSize += file.size

      newFiles.push({
        id: generateId(),
        name: file.name,
        size: file.size,
        type: resolveFileType(file),
        file,
      })
    }

    if (newFiles.length > 0) setAttachedFiles((prev) => [...prev, ...newFiles])
    if (errors.length > 0) {
      const description = errors.join('. ')
      if (newFiles.length === 0) toast.error("Couldn't add files", { description })
      else toast.warning(`Added ${newFiles.length} of ${offered.length} files`, { description })
    }
    for (const file of newFiles) {
      if (file.type.startsWith('image/')) void loadPreview(file)
    }
  }

  const handleRemoveFile = (fileId: string) => {
    setAttachedFiles((prev) => prev.filter((f) => f.id !== fileId))
  }

  const handleSubmit = async () => {
    if (isBusy) return
    if (!inputValue.trim() && attachedFiles.length === 0) return
    setInputValue('')
    setAttachedFiles([])
    if (!isTouchMobileViewport()) textareaRef.current?.focus()

    const wasSent = await onSubmit?.(inputValue.trim(), attachedFiles)
    if (wasSent === false) {
      setInputValue((current) => current || inputValue)
      setAttachedFiles((current) => (current.length > 0 ? current : attachedFiles))
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !isImeKeyEvent(e) && !isTouchMobileViewport()) {
      e.preventDefault()
      handleSubmit()
    }
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData.files.length === 0) return
    e.preventDefault()
    addFiles(e.clipboardData.files)
  }

  const canSubmit = inputValue.trim().length > 0 || attachedFiles.length > 0
  const atFileLimit = attachedFiles.length >= MAX_CHAT_FILES

  return (
    <div className='w-full px-4 pb-[max(12px,env(safe-area-inset-bottom))] md:p-0'>
      <ComposerFrame
        role='group'
        aria-label='Chat message input'
        focusTargetRef={textareaRef}
        dropping={dragCounter > 0 && 'files'}
        className='z-10'
        onDragEnter={(e) => {
          if (!isFileDrag(e)) return
          e.preventDefault()
          setDragCounter((prev) => prev + 1)
        }}
        onDragOver={(e) => {
          if (!isFileDrag(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={(e) => {
          if (isFileDrag(e)) setDragCounter((prev) => Math.max(0, prev - 1))
        }}
        onDrop={(e) => {
          if (!isFileDrag(e)) return
          e.preventDefault()
          setDragCounter(0)
          addFiles(e.dataTransfer.files)
          textareaRef.current?.focus()
        }}
      >
        <AttachedFilesList
          attachedFiles={attachedFiles.map((file) => ({
            id: file.id,
            name: file.name,
            size: file.size,
            type: file.type,
            previewUrl: file.dataUrl,
          }))}
          onRemoveFile={handleRemoveFile}
        />
        <ComposerTextarea
          inputRef={textareaRef}
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder='Message…'
          aria-label='Message'
        />
        <ComposerToolbar
          leading={
            <ComposerAttachChip
              onClick={() => fileInputRef.current?.click()}
              disabled={atFileLimit}
              disabledReason={atFileLimit ? `Max ${MAX_CHAT_FILES} files` : undefined}
            />
          }
          submit={
            <ComposerSubmitButton
              running={isBusy}
              onStop={onStopStreaming}
              onSubmit={handleSubmit}
              canSubmit={canSubmit}
            />
          }
        />
        <input
          ref={fileInputRef}
          type='file'
          multiple
          accept={CHAT_ACCEPT_ATTRIBUTE}
          onChange={(e) => {
            addFiles(e.target.files)
            e.target.value = ''
          }}
          className='hidden'
        />
      </ComposerFrame>
    </div>
  )
}
