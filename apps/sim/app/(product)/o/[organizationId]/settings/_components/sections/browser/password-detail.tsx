'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Input } from '@sim/emcn/field/inputs'
import { toast } from '@/lib/toast/sink'
import { DetailHeader } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type BrowserCredential,
  getDesktopBridge,
  useDeleteBrowserCredentials,
} from '@/app/(product)/_lib/data/desktop'
import { CredentialIcon } from '@/app/(product)/o/[organizationId]/settings/_components/sections/browser/credential-icon'

const MASK_PLACEHOLDER = '•'.repeat(12)

/**
 * A revealed password hides itself again: long enough to read or type, short enough that walking
 * away does not leave it on screen.
 */
const REVEAL_TIMEOUT_MS = 30_000

export function siteLabel(origin: string): string {
  return origin.replace(/^https?:\/\//, '')
}

interface PasswordDetailProps {
  credential: BrowserCredential
  onBack: () => void
}

/**
 * One saved login. Sim holds no plaintext until the shell hands it over after Touch ID, and copying
 * never brings the password into this page at all.
 */
export function PasswordDetail({ credential, onBack }: PasswordDetailProps) {
  const [revealed, setRevealed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const deleteCredentials = useDeleteBrowserCredentials()
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const hide = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = null
    setRevealed(null)
  }

  // The reveal timer may not outlive this view; another credential mounts its own (`key`).
  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current)
    },
    []
  )

  const toggleReveal = async () => {
    if (revealed !== null) {
      hide()
      return
    }
    const credentials = getDesktopBridge()?.browserCredentials
    if (!credentials) return
    setBusy(true)
    try {
      // The shell prompts for Touch ID here; null means the user declined.
      const password = await credentials.reveal(credential.id)
      if (password === null) return
      setRevealed(password)
      hideTimer.current = setTimeout(hide, REVEAL_TIMEOUT_MS)
    } catch {
      toast.error('Could not show that password')
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    const credentials = getDesktopBridge()?.browserCredentials
    if (!credentials?.copy) return
    setBusy(true)
    try {
      await credentials.copy(credential.id)
    } catch {
      toast.error('Could not copy that password')
    } finally {
      setBusy(false)
    }
  }

  const deletePassword = async () => {
    hide()
    try {
      await deleteCredentials.mutateAsync(credential.id)
    } catch {
      throw new Error('Could not delete that password')
    }
    onBack()
  }

  const site = siteLabel(credential.origin)
  /** Windows has no copy: its clipboard history keeps what clearing the clipboard removes. */
  const canCopy = typeof getDesktopBridge()?.browserCredentials?.copy === 'function'
  return (
    <>
      <DetailHeader
        backLabel='Passwords'
        onBack={onBack}
        title={site}
        description='Encrypted on this device; Chat can never read, choose or type it'
      />
      <SettingsSection title='Login'>
        <SettingsRow
          label='Site'
          description='The site this password signs in to'
          leading={<CredentialIcon icon={credential.icon} />}
          field
        >
          <Input label='Site' value={credential.origin} placeholder='Site' viewOnly />
        </SettingsRow>
        <SettingsRow label='Username' description='The username saved with this password' field>
          <Input
            label='Username'
            value={credential.username || '—'}
            placeholder='Username'
            viewOnly
          />
        </SettingsRow>
        <SettingsRow label='Password' description='Stored encrypted on this device' field>
          <Input
            label='Password'
            value={revealed ?? MASK_PLACEHOLDER}
            placeholder='Password'
            readOnly
            masked={revealed === null}
            autoComplete='off'
            spellCheck={false}
            trailing={
              <>
                <Button
                  label={revealed ? 'Hide password' : 'Show password'}
                  iconLeft={revealed ? 'eye-off' : 'eye'}
                  size='sm'
                  disabled={busy}
                  onClick={() => void toggleReveal()}
                />
                {canCopy && (
                  <Button
                    label='Copy password'
                    iconLeft='I006'
                    size='sm'
                    disabled={busy}
                    onClick={() => void copy()}
                  />
                )}
              </>
            }
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title='Manage password'>
        <SettingsRow
          label='Delete password'
          description='Delete the saved password for this site from this device'
        >
          <Button
            variant='destructive'
            size='sm'
            disabled={busy}
            onClick={() => setConfirmingDelete(true)}
          >
            Delete
          </Button>
        </SettingsRow>
      </SettingsSection>
      <AlertDialog
        target={confirmingDelete}
        onClose={() => setConfirmingDelete(false)}
        title='Delete password'
        description={`Sim will delete the saved password for ${site}. Your account on that site is not affected.`}
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={deletePassword}
      />
    </>
  )
}
