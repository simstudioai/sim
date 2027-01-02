'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { BrowserCredentialMetadata } from '@sim/desktop-bridge'
import {
  BUSY_DISABLED_REASON,
  Button,
  ChipConfirmModal,
  ChipCopyInput,
  ChipInput,
  Duplicate,
  Eye,
  EyeOff,
  toast,
} from '@sim/emcn'
import { BrowserCredentialIcon } from '@/components/browser-credential-icon'
import { SettingsField } from '@/components/settings/settings-field'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { getDesktopBridge } from '@/lib/desktop'
import { deleteAction, disabledBy } from '@/app/workspace/[workspaceId]/components/row-actions'
import { siteLabel } from '@/app/workspace/[workspaceId]/settings/components/browser/utils'

const MASK_PLACEHOLDER = '\u2022'.repeat(12)

/**
 * A revealed password re-hides itself rather than staying on screen for the
 * rest of the session. Long enough to read or type, short enough that walking
 * away does not leave it visible.
 */
const REVEAL_TIMEOUT_MS = 30_000

interface PasswordDetailProps {
  credential: BrowserCredentialMetadata
  onBack: () => void
  onForgotten: (credentials: BrowserCredentialMetadata[]) => void
}

/**
 * One saved login.
 *
 * The password is masked like any other secret field, but unlike the Secrets
 * page it does not reveal on focus — Sim does not hold the plaintext until the
 * shell hands it over, and the shell asks for Touch ID first. Copying never
 * brings the password into this page at all.
 */
export function PasswordDetail({ credential, onBack, onForgotten }: PasswordDetailProps) {
  const [revealed, setRevealed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const hide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = null
    setRevealed(null)
  }, [])

  // Nothing revealed may outlive this view.
  useEffect(() => hide, [hide])

  const toggleReveal = useCallback(async () => {
    if (revealed !== null) {
      hide()
      return
    }
    const bridge = getDesktopBridge()?.browserCredentials
    if (!bridge) return
    setBusy(true)
    try {
      // The shell prompts for Touch ID here; null means the user declined.
      const password = await bridge.reveal(credential.id)
      if (password === null) return
      setRevealed(password)
      hideTimer.current = setTimeout(hide, REVEAL_TIMEOUT_MS)
    } catch (error) {
      toastError("Couldn't show password", error)
    } finally {
      setBusy(false)
    }
  }, [credential.id, hide, revealed])

  const copy = useCallback(async () => {
    const bridge = getDesktopBridge()?.browserCredentials
    if (!bridge?.copy) return
    setBusy(true)
    try {
      await bridge.copy(credential.id)
      toast.success('Password copied')
    } catch (error) {
      toastError("Couldn't copy password", error)
    } finally {
      setBusy(false)
    }
  }, [credential.id])

  const remove = async () => {
    const bridge = getDesktopBridge()?.browserCredentials
    if (!bridge) return
    setBusy(true)
    try {
      hide()
      onForgotten(await bridge.forget(credential.id))
      onBack()
    } catch {
      throw new Error("Couldn't delete password")
    } finally {
      setBusy(false)
    }
  }

  const site = siteLabel(credential.origin)
  const busyState = disabledBy(busy ? BUSY_DISABLED_REASON : undefined)
  // Absent where the OS clipboard keeps history Sim cannot clear (Windows).
  const canCopy = typeof getDesktopBridge()?.browserCredentials?.copy === 'function'
  return (
    <>
      <SettingsPanel
        back={{ onSelect: onBack }}
        title={site}
        actions={[deleteAction(() => setConfirmingDelete(true), busyState)]}
      >
        <SettingsSection label='Login'>
          <SettingsField label='Site'>
            <div className='flex items-center gap-2'>
              <div className='flex size-4 shrink-0 items-center justify-center'>
                <BrowserCredentialIcon icon={credential.icon} />
              </div>
              <ChipCopyInput value={credential.origin} copyLabel='Copy site' />
            </div>
          </SettingsField>

          {credential.username && (
            <SettingsField label='Username'>
              <ChipCopyInput value={credential.username} copyLabel='Copy username' />
            </SettingsField>
          )}

          <SettingsField label='Password'>
            <ChipInput
              readOnly
              aria-label='Password'
              value={revealed ?? MASK_PLACEHOLDER}
              inputClassName={revealed ? undefined : '[-webkit-text-security:disc]'}
              autoComplete='off'
              spellCheck={false}
              endAdornment={
                <>
                  <Button
                    type='button'
                    variant='quiet'
                    size='icon-sm'
                    {...busyState}
                    onClick={() => void toggleReveal()}
                    aria-label={revealed ? 'Hide password' : 'Show password'}
                  >
                    {revealed ? <EyeOff className='size-3.5' /> : <Eye className='size-3.5' />}
                  </Button>
                  {canCopy && (
                    <Button
                      type='button'
                      variant='quiet'
                      size='icon-sm'
                      {...busyState}
                      onClick={() => void copy()}
                      aria-label='Copy password'
                    >
                      <Duplicate className='size-3.5' />
                    </Button>
                  )}
                </>
              }
            />
          </SettingsField>
        </SettingsSection>
      </SettingsPanel>

      <ChipConfirmModal
        open={confirmingDelete}
        onOpenChange={(open) => !open && setConfirmingDelete(false)}
        title={`Delete password for ${site}`}
        text='Your account on that site is not affected'
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting…',
          onClick: remove,
        }}
      />
    </>
  )
}
