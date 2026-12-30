'use client'

import { useEffect, useRef, useState } from 'react'
import { AuthButton } from '@sim/auth-ui'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { startDesktopSourceBrowser } from '@/lib/desktop/source-browser'
import { DesktopHandoffShell } from '@/app/desktop/components/desktop-handoff-shell'
import { buildConnectCompletePath } from '@/app/desktop/connect/validation'

interface SourceConnectLauncherProps {
  requestId: string
  state: string
  port: number
}

export function SourceConnectLauncher({ requestId, state, port }: SourceConnectLauncherProps) {
  const started = useRef<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void startDesktopSourceBrowser(requestId, state, port).catch((failure) => {
      setError(
        getUserFacingErrorMessage(failure, "Couldn't start this connection. Try again from Sim.")
      )
    })
  }, [requestId, state, port])
  return (
    <DesktopHandoffShell
      title={error ? "Couldn't connect" : 'Connecting your account'}
      description={error ?? "Continue here. You'll return to the Sim desktop app when you're done."}
    >
      {error && (
        <AuthButton
          onClick={() =>
            window.location.replace(
              `${buildConnectCompletePath(state, port)}&error=connection_failed`
            )
          }
        >
          Back to Sim
        </AuthButton>
      )}
    </DesktopHandoffShell>
  )
}
