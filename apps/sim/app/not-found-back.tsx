'use client'

import { AuthButton } from '@sim/auth-ui'
import { useCanGoBack } from '@/hooks/use-can-go-back'

/** Back, shown only when the browser's Back stays on this site. */
export function NotFoundBack() {
  const canGoBack = useCanGoBack()
  if (!canGoBack) return null
  return <AuthButton onClick={() => window.history.back()}>Back</AuthButton>
}
