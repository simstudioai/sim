interface ToastAction {
  label: string
  onClick: () => void
}

/** The legacy toast's options; each toaster honours what it can draw. */
interface ToastOptions {
  description?: string
  /** A stable id: raising it again replaces this notice instead of stacking another. */
  noticeId?: string
  action?: ToastAction
  /** A lesser action set before `action`. Taking it settles nothing, so the notice stays up. */
  secondaryAction?: ToastAction
  onDismiss?: () => void
  onUserDismiss?: () => void
  duration?: number
  persistAcrossRoutes?: boolean
}

interface ToastInput extends ToastOptions {
  message: string
  variant?: 'default' | 'success' | 'error' | 'warning' | 'info'
}

interface ToastSink {
  show(toast: ToastInput): string
  dismiss(id: string): void
}

let sink: ToastSink | null = null

function deliver(input: ToastInput): string {
  return sink?.show(input) ?? ''
}

function withVariant(variant: NonNullable<ToastInput['variant']>) {
  return (message: string, options?: ToastOptions) => deliver({ ...options, message, variant })
}

/**
 * The same call shape as the legacy `toast`, delivered to whichever toaster the page's root connects:
 * the Platform's notification tray, or the site's legacy toaster (`app/_shell/toast-sink.tsx`). Modules
 * both trees reach, such as query hooks, raise toasts here so neither tree bundles the other's toaster.
 * A call with nothing connected is dropped.
 */
export const toast = Object.assign((input: ToastInput) => deliver(input), {
  success: withVariant('success'),
  error: withVariant('error'),
  warning: withVariant('warning'),
  info: withVariant('info'),
  dismiss: (id: string) => sink?.dismiss(id),
})

export function connectToastSink(next: ToastSink): () => void {
  sink = next
  return () => {
    if (sink === next) sink = null
  }
}
