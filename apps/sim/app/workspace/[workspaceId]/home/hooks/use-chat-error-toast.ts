import { useEffect, useRef } from 'react'
import { toast } from '@sim/emcn'

interface UseChatErrorToastProps {
  /** The chat's latest error, or `null` when it has none. */
  error: string | null
}

const FIXED_TITLE = /^Couldn't [^.]+$/

/**
 * Shows a chat's latest error as a toast, replacing the one before so automatic retries never stack.
 * A fixed `Couldn't X` error is the title; any other text (server or stream detail) goes under the
 * generic title as its description.
 */
export function useChatErrorToast({ error }: UseChatErrorToastProps) {
  const shownRef = useRef<string | null>(null)
  useEffect(() => {
    if (!error) return
    if (shownRef.current) toast.dismiss(shownRef.current)
    shownRef.current = FIXED_TITLE.test(error)
      ? toast.error(error)
      : toast.error("Couldn't get a response", { description: error.replace(/\.$/, '') })
  }, [error])
}
