import { useEffect, useRef } from 'react'
import { usePostHog } from '@/hooks/use-posthog'

interface UseReportBoundaryErrorProps {
  error: Error & { digest?: string }
  /** Which boundary caught it, e.g. `SettingsError`. */
  boundary: string
}

/**
 * Reports an error an `error.tsx` boundary caught to PostHog Error Tracking, once per error
 * object, waiting for the consented client: a route's crash on a hard load is sent once
 * analytics starts, and nothing is sent without consent.
 *
 * The client is the one read at render. `global-error` replaces the root layout, whose
 * provider unpublishes the client as it unmounts in the same commit, before this effect
 * runs; that is an unmount, not a consent withdrawal, and reading the client later would
 * drop every root-level crash.
 */
export function useReportBoundaryError({ error, boundary }: UseReportBoundaryErrorProps): void {
  const posthog = usePostHog()
  const reportedRef = useRef<Error | null>(null)

  useEffect(() => {
    if (!posthog || reportedRef.current === error) return
    reportedRef.current = error
    try {
      posthog.captureException(error, { digest: error.digest, error_boundary: boundary })
    } catch {}
  }, [posthog, error, boundary])
}
