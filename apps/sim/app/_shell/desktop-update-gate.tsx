'use client'

import { useEffect, useState } from 'react'
import type { DesktopUpdateState } from '@sim/desktop-bridge'
import { Chip, FieldError, pageHeadingClassName, useNativeSurfaceOcclusionReady } from '@sim/emcn'
import type { DesktopUpdatePlatform } from '@/lib/api/contracts/desktop-update'
import {
  getDesktopBridge,
  getDesktopPlatform,
  getDesktopShellVersion,
  getDesktopUpdates,
} from '@/lib/desktop'
import { isShellOutdated } from '@/lib/desktop/min-version'
import { useDesktopUpdateState } from '@/hooks/use-desktop-update-state'

/**
 * Resolves this deployment's channel to the newest release's installer, so a
 * manual download lands on the same build the updater would have installed.
 */
const DOWNLOAD_REDIRECT_PATH = '/api/desktop/update/download'

const DOWNLOAD_FALLBACK_URL = 'https://github.com/simstudioai/sim/releases/latest'

function manualDownloadUrl(): string {
  const origin = window.location.origin
  // openExternal only accepts https, so an http self-hosted origin cannot
  // serve the redirect to the system browser.
  if (!origin.startsWith('https://')) return DOWNLOAD_FALLBACK_URL
  // Shells that cannot report their platform predate Windows support: macOS.
  const platform: DesktopUpdatePlatform = getDesktopPlatform() === 'win32' ? 'windows' : 'mac'
  return `${origin}${DOWNLOAD_REDIRECT_PATH}?platform=${platform}`
}

interface GateAction {
  label: string
  disabled?: boolean
  disabledReason?: string
  onClick: () => void
}

/** Null when the organization manages updates, so there is nothing to click. */
function gateActionFor(state: DesktopUpdateState): GateAction | null {
  if (state.disabledByPolicy) return null
  const updates = getDesktopUpdates()
  if (!updates) {
    // Shells too old to expose the updater surface still auto-update in the
    // background; the button covers the manual path.
    return {
      label: 'Get the latest version',
      onClick: () => void getDesktopBridge()?.openExternal(manualDownloadUrl()),
    }
  }
  switch (state.status) {
    case 'checking':
      return {
        label: 'Checking for updates…',
        disabled: true,
        disabledReason: 'Wait for the check to finish',
        onClick: () => {},
      }
    case 'downloading':
      return {
        label:
          state.percent !== undefined ? `Downloading ${state.percent}%` : 'Downloading update…',
        disabled: true,
        disabledReason: 'Wait for the download to finish',
        onClick: () => {},
      }
    case 'ready':
      return { label: 'Restart to update', onClick: () => updates.install({ mandatory: true }) }
    default:
      // idle, available, and error all advance the same way: check() checks
      // for an update or starts the download of one already found.
      return { label: 'Download update', onClick: () => updates.check() }
  }
}

/**
 * The minimum-shell-version takeover for the desktop app.
 *
 * The web app deploys continuously while installed shells lag behind. Bridge
 * changes must normally stay backward compatible (enforced in CI by the
 * desktop-bridge contract audit); when a release is genuinely breaking,
 * `MIN_DESKTOP_VERSION` is bumped and shells below it get this full-screen
 * blocker instead of silently broken features. Renders nothing in browsers
 * and on shells at or above the floor.
 */
export function DesktopUpdateGate() {
  const [outdated, setOutdated] = useState(false)
  const updateState = useDesktopUpdateState()

  useEffect(() => {
    if (!getDesktopBridge() || !isShellOutdated(getDesktopShellVersion())) {
      return
    }
    setOutdated(true)
  }, [])

  const nativeSurfaceReady = useNativeSurfaceOcclusionReady(outdated, 'takeover')

  if (!outdated) {
    return null
  }

  const action = gateActionFor(updateState)

  return (
    <div
      className='fixed inset-0 z-[var(--z-shell-gate)] flex flex-col items-center justify-center gap-4 bg-[var(--bg)] px-8 text-center'
      style={{ visibility: nativeSurfaceReady ? undefined : 'hidden' }}
      data-native-surface-occlusion='takeover'
    >
      <div className='flex max-w-sm flex-col gap-2'>
        <h1 className={pageHeadingClassName}>Update Sim to continue</h1>
        <p className='text-sm text-[var(--text-muted)]'>
          This version of the Sim desktop app is no longer supported.
        </p>
      </div>
      {action ? (
        <Chip
          variant='primary'
          disabled={action.disabled}
          disabledReason={action.disabledReason}
          onClick={action.onClick}
        >
          {action.label}
        </Chip>
      ) : (
        <p className='text-sm text-[var(--text-muted)]'>
          Your organization manages Sim updates. Ask your IT team for the newest version.
        </p>
      )}
      {updateState.status === 'error' && (
        <FieldError>Couldn't download update. Check your connection and try again</FieldError>
      )}
    </div>
  )
}
