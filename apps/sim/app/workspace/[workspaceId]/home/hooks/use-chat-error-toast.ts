import { useEffect, useRef } from 'react'
import { toast } from '@sim/emcn'
import type { ChatError } from '@/app/workspace/[workspaceId]/home/types'

interface UseChatErrorToastProps {
  /** The chat's latest error, or `null` when it has none. */
  error: ChatError | null
}

/**
 * Shows a chat's latest error as a toast, replacing the one before so automatic retries never stack.
 * The same failure raised again while it is still the latest error keeps its toast.
 */
export function useChatErrorToast({ error }: UseChatErrorToastProps) {
  const shownRef = useRef<string | null>(null)
  const title = error?.title
  const description = error?.description?.replace(/\.$/, '')
  useEffect(() => {
    if (!title) return
    if (shownRef.current) toast.dismiss(shownRef.current)
    shownRef.current = toast.error(title, description ? { description } : undefined)
  }, [title, description])
}
