'use client'

import { useState } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  Label,
  toast,
  useCopyToClipboard,
} from '@sim/emcn'
import {
  describeTwoFactorError,
  normalizeTotpCode,
  readTotpSecret,
  TOTP_CODE_LENGTH,
  type TwoFactorEnrollment,
  TwoFactorQrCode,
} from '@/components/two-factor'
import { useSession } from '@/lib/auth/client'
import { getActiveOrganizationId } from '@/lib/auth/session-response'
import {
  useConfirmTwoFactorSetup,
  useDisableTwoFactor,
  useHasPasswordAccount,
  useOrganizationTwoFactorPolicy,
  useRegenerateBackupCodes,
  useStartTwoFactorSetup,
} from '@/hooks/queries/two-factor'

type Dialog = 'setup' | 'regenerate' | 'disable'

/**
 * The signed-in user's own two-factor authentication: set it up with an authenticator app, and
 * once it is on, replace the backup codes or turn it off. Changes ask for the account password
 * when the account has one, and the guard asks for a current code before anything is replaced or
 * removed.
 */
export function TwoFactorSettings() {
  const { data: session } = useSession()
  const userId = session?.user?.id
  const enabled = session?.user?.twoFactorEnabled === true
  const organizationId = getActiveOrganizationId(session) ?? undefined
  const passwordAccount = useHasPasswordAccount(userId)
  const policy = useOrganizationTwoFactorPolicy(organizationId)
  const requiredByOrganization = policy.data?.requireTwoFactor === true
  const hasPassword = passwordAccount.data === true

  const startSetup = useStartTwoFactorSetup()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [enrollment, setEnrollment] = useState<TwoFactorEnrollment | null>(null)

  const closeDialog = () => {
    setDialog(null)
    setEnrollment(null)
    startSetup.reset()
  }

  const handleSetUp = () => {
    if (hasPassword) {
      setDialog('setup')
      return
    }
    startSetup.mutate(
      {},
      {
        onSuccess: (created) => {
          setEnrollment(created)
          setDialog('setup')
        },
        onError: (error) =>
          toast.error(describeTwoFactorError(error, 'Could not start two-factor setup')),
      }
    )
  }

  return (
    <>
      <div className='flex items-center justify-between gap-3'>
        <div className='flex items-center gap-2'>
          <Label>Two-factor authentication</Label>
          {enabled && <span className='text-[var(--text-muted)] text-caption'>On</span>}
        </div>
        <div className='flex shrink-0 items-center gap-2'>
          {enabled ? (
            <>
              <Chip onClick={() => setDialog('regenerate')} disabled={passwordAccount.isPending}>
                Regenerate backup codes
              </Chip>
              {requiredByOrganization ? (
                <span className='text-[var(--text-muted)] text-caption'>
                  Required by your organization
                </span>
              ) : (
                <Chip onClick={() => setDialog('disable')} disabled={passwordAccount.isPending}>
                  Turn off
                </Chip>
              )}
            </>
          ) : (
            <Chip
              onClick={handleSetUp}
              disabled={passwordAccount.isPending || startSetup.isPending}
            >
              {startSetup.isPending && !dialog ? 'Setting up...' : 'Set up'}
            </Chip>
          )}
        </div>
      </div>

      {dialog === 'setup' && (
        <SetupModal
          enrollment={enrollment}
          onEnrollment={setEnrollment}
          startSetup={startSetup}
          onClose={closeDialog}
        />
      )}
      {(dialog === 'regenerate' || dialog === 'disable') && (
        <StepUpModal action={dialog} hasPassword={hasPassword} onClose={closeDialog} />
      )}
    </>
  )
}

interface SetupModalProps {
  /** Null until the password step (when the account has a password) creates one. */
  enrollment: TwoFactorEnrollment | null
  onEnrollment: (enrollment: TwoFactorEnrollment) => void
  startSetup: ReturnType<typeof useStartTwoFactorSetup>
  onClose: () => void
}

function SetupModal({ enrollment, onEnrollment, startSetup, onClose }: SetupModalProps) {
  const confirmSetup = useConfirmTwoFactorSetup()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const busy = startSetup.isPending || confirmSetup.isPending

  const handlePassword = () => {
    if (!password || busy) return
    startSetup.mutate({ password }, { onSuccess: onEnrollment })
  }

  const handleConfirm = () => {
    if (code.length !== TOTP_CODE_LENGTH || busy) return
    confirmSetup.mutate(
      { code },
      {
        onSuccess: () => {
          toast.success('Two-factor authentication is on')
          onClose()
        },
        onError: () => setCode(''),
      }
    )
  }

  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      srTitle='Set up two-factor authentication'
      dismissDisabled={busy}
    >
      <ChipModalHeader onClose={onClose}>Set up two-factor authentication</ChipModalHeader>
      {enrollment ? (
        <>
          <ChipModalBody>
            <EnrollmentDetails enrollment={enrollment} />
            <ChipModalField
              type='input'
              title='Authentication code'
              value={code}
              onChange={(value) => {
                setCode(normalizeTotpCode(value))
                confirmSetup.reset()
              }}
              inputMode='numeric'
              autoComplete='one-time-code'
              maxLength={TOTP_CODE_LENGTH}
              mono
              disabled={busy}
              error={
                confirmSetup.error
                  ? describeTwoFactorError(confirmSetup.error, 'Could not verify the code')
                  : undefined
              }
            />
          </ChipModalBody>
          <ChipModalFooter
            onCancel={onClose}
            cancelDisabled={busy}
            primaryAction={{
              label: confirmSetup.isPending ? 'Verifying...' : 'Turn on',
              onClick: handleConfirm,
              disabled: code.length !== TOTP_CODE_LENGTH || busy,
            }}
          />
        </>
      ) : (
        <>
          <ChipModalBody>
            <ChipModalField
              type='input'
              inputType='password'
              title='Password'
              value={password}
              onChange={(value) => {
                setPassword(value)
                startSetup.reset()
              }}
              autoComplete='current-password'
              disabled={busy}
              error={
                startSetup.error
                  ? describeTwoFactorError(startSetup.error, 'Could not start setup')
                  : undefined
              }
            />
          </ChipModalBody>
          <ChipModalFooter
            onCancel={onClose}
            cancelDisabled={busy}
            primaryAction={{
              label: startSetup.isPending ? 'Checking...' : 'Continue',
              onClick: handlePassword,
              disabled: !password || busy,
            }}
          />
        </>
      )}
    </ChipModal>
  )
}

function EnrollmentDetails({ enrollment }: { enrollment: TwoFactorEnrollment }) {
  const secret = readTotpSecret(enrollment.totpURI)
  return (
    <>
      <div className='flex flex-col gap-3 px-2'>
        <p className='text-[var(--text-secondary)] text-sm'>
          Scan this QR code with your authenticator app, then enter the 6-digit code it shows.
        </p>
        <TwoFactorQrCode
          uri={enrollment.totpURI}
          className='size-[176px] self-center rounded-lg border border-[var(--border)]'
        />
      </div>
      {secret && (
        <ChipModalField type='copy' title='Setup key' value={secret} copyLabel='Copy setup key' />
      )}
      <BackupCodes codes={enrollment.backupCodes} />
    </>
  )
}

function BackupCodes({ codes }: { codes: string[] }) {
  const { copied, copy } = useCopyToClipboard()
  return (
    <ChipModalField
      type='custom'
      title='Backup codes'
      titleActions={
        <Chip onClick={() => void copy(codes.join('\n'))}>{copied ? 'Copied' : 'Copy all'}</Chip>
      }
      hint='Each code works once. Save them somewhere safe in case you lose your authenticator app.'
    >
      <ul className='grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-[var(--border)] px-3 py-2 font-mono text-[var(--text-primary)] text-small'>
        {codes.map((backupCode) => (
          <li key={backupCode}>{backupCode}</li>
        ))}
      </ul>
    </ChipModalField>
  )
}

interface StepUpModalProps {
  action: 'regenerate' | 'disable'
  hasPassword: boolean
  onClose: () => void
}

/** Asks for a current code (and the password, when there is one) before replacing or removing. */
function StepUpModal({ action, hasPassword, onClose }: StepUpModalProps) {
  const disable = useDisableTwoFactor()
  const regenerate = useRegenerateBackupCodes()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [newCodes, setNewCodes] = useState<string[] | null>(null)

  const mutation = action === 'disable' ? disable : regenerate
  const busy = mutation.isPending
  const title =
    action === 'disable' ? 'Turn off two-factor authentication' : 'Regenerate backup codes'
  const trimmedCode = code.trim()
  const canSubmit = trimmedCode.length > 0 && (!hasPassword || password.length > 0) && !busy

  const handleSubmit = () => {
    if (!canSubmit) return
    const variables = { code: trimmedCode, password: hasPassword ? password : undefined }
    if (action === 'disable') {
      disable.mutate(variables, {
        onSuccess: () => {
          toast.success('Two-factor authentication is off')
          onClose()
        },
      })
      return
    }
    regenerate.mutate(variables, { onSuccess: setNewCodes })
  }

  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      srTitle={title}
      dismissDisabled={busy}
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      {newCodes ? (
        <>
          <ChipModalBody>
            <BackupCodes codes={newCodes} />
          </ChipModalBody>
          <ChipModalFooter hideCancel primaryAction={{ label: 'Done', onClick: onClose }} />
        </>
      ) : (
        <>
          <ChipModalBody>
            {action === 'regenerate' && (
              <p className='px-2 text-[var(--text-secondary)] text-sm'>
                Your current backup codes stop working.
              </p>
            )}
            {hasPassword && (
              <ChipModalField
                type='input'
                inputType='password'
                title='Password'
                value={password}
                onChange={(value) => {
                  setPassword(value)
                  mutation.reset()
                }}
                autoComplete='current-password'
                disabled={busy}
              />
            )}
            <ChipModalField
              type='input'
              title='Authentication or backup code'
              value={code}
              onChange={(value) => {
                setCode(value)
                mutation.reset()
              }}
              autoComplete='one-time-code'
              mono
              disabled={busy}
            />
            <ChipModalError>
              {mutation.error
                ? describeTwoFactorError(
                    mutation.error,
                    action === 'disable'
                      ? 'Could not turn off two-factor authentication'
                      : 'Could not regenerate backup codes'
                  )
                : null}
            </ChipModalError>
          </ChipModalBody>
          <ChipModalFooter
            onCancel={onClose}
            cancelDisabled={busy}
            primaryAction={{
              label: busy
                ? action === 'disable'
                  ? 'Turning off...'
                  : 'Regenerating...'
                : action === 'disable'
                  ? 'Turn off'
                  : 'Regenerate',
              onClick: handleSubmit,
              disabled: !canSubmit,
              variant: action === 'disable' ? 'destructive' : 'primary',
            }}
          />
        </>
      )}
    </ChipModal>
  )
}
