import { useCallback, useRef, useState } from 'react'
import { toast } from '@sim/emcn'
import { generateId } from '@sim/utils/id'

export interface ChatFile {
  id: string
  name: string
  size: number
  type: string
  file: File
}

export const MAX_CHAT_FILES = 15
const MAX_CHAT_FILE_SIZE_BYTES = 10 * 1024 * 1024

/**
 * Hook for handling file uploads in the chat modal
 * Manages file state, validation, and drag-drop functionality
 */
export function useChatFileUpload() {
  const [chatFiles, setChatFiles] = useState<ChatFile[]>([])
  const chatFilesRef = useRef<ChatFile[]>([])
  const [dragCounter, setDragCounter] = useState(0)

  const isDragOver = dragCounter > 0

  const commitFiles = useCallback((next: ChatFile[]) => {
    chatFilesRef.current = next
    setChatFiles(next)
  }, [])

  /**
   * Validates and adds files. Reads the ref, not render state, so rapid additions
   * see each other and the refusal toast fires once.
   */
  const addFiles = useCallback(
    (files: File[]) => {
      const currentFiles = chatFilesRef.current
      const remainingSlots = Math.max(0, MAX_CHAT_FILES - currentFiles.length)
      const refused: string[] = []
      const validNewFiles: ChatFile[] = []

      for (const file of files.slice(0, remainingSlots)) {
        if (file.size > MAX_CHAT_FILE_SIZE_BYTES) {
          refused.push(`"${file.name}" is over 10 MB`)
          continue
        }
        const isDuplicate = [...currentFiles, ...validNewFiles].some(
          (existing) => existing.name === file.name && existing.size === file.size
        )
        if (isDuplicate) {
          refused.push(`"${file.name}" is already attached`)
          continue
        }
        validNewFiles.push({
          id: generateId(),
          name: file.name,
          size: file.size,
          type: file.type,
          file,
        })
      }

      if (refused.length > 0) {
        toast.error("Couldn't add files", { description: refused.join(', ') })
      }
      if (validNewFiles.length > 0) {
        commitFiles([...currentFiles, ...validNewFiles])
      }
    },
    [commitFiles]
  )

  const removeFile = useCallback(
    (fileId: string) => {
      commitFiles(chatFilesRef.current.filter((f) => f.id !== fileId))
    },
    [commitFiles]
  )

  const clearFiles = useCallback(() => {
    commitFiles([])
  }, [commitFiles])

  /**
   * Handle file input change
   */
  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files
      if (!files) return

      const fileArray = Array.from(files)
      addFiles(fileArray)

      // Reset input value to allow selecting the same file again
      e.target.value = ''
    },
    [addFiles]
  )

  /**
   * Handle drag enter
   */
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragCounter((prev) => prev + 1)
  }, [])

  /**
   * Handle drag over
   */
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }, [])

  /**
   * Handle drag leave
   */
  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragCounter((prev) => Math.max(0, prev - 1))
  }, [])

  /**
   * Handle drop
   */
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setDragCounter(0)

      const droppedFiles = Array.from(e.dataTransfer.files)
      if (droppedFiles.length > 0) {
        addFiles(droppedFiles)
      }
    },
    [addFiles]
  )

  return {
    chatFiles,
    isDragOver,
    addFiles,
    removeFile,
    clearFiles,
    handleFileInputChange,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  }
}
