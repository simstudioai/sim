import { useEffect, useRef } from 'react'
import { toast } from '@sim/emcn'

interface UseChatErrorToastProps {
  /** The chat's latest error, or `null` when it has none. */
  error: string | null
}

/** Shows a chat's latest error as a toast, replacing the one before so automatic retries never stack. */
export function useChatErrorToast({ error }: UseChatErrorToastProps) {
  const shownRef = useRef<string | null>(null)
  useEffect(() => {
    if (!error) return
    if (shownRef.current) toast.dismiss(shownRef.current)
    shownRef.current = toast.error(error)
  }, [error])
}
