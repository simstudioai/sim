'use client'

import { type RefObject, useRef, useState } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  CopyButton,
  toast,
} from '@sim/emcn'
import { Ban, KeySquare, Phone, RefreshCw } from '@sim/emcn/icons'
import {
  BACKUP_CODES_HINT,
  describeTwoFactorError,
  normalizeStepUpCode,
  normalizeTotpCode,
  readTotpSecret,
  TOTP_CODE_LENGTH,
  type TwoFactorEnrollment,
} from '@/components/two-factor'
import { TwoFactorQrCode } from '@/components/two-factor/qr-code'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { getActiveOrganizationId } from '@/lib/auth/session-response'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  useConfirmTwoFactorSetup,
  useDisableTwoFactor,
  useHasPasswordAccount,
  useOrganizationTwoFactorPolicy,
  useRegenerateBackupCodes,
  useReplaceAuthenticatorApp,
  useStartTwoFactorSetup,
} from '@/hooks/queries/two-factor'

type Dialog = 'setup' | 'regenerate' | 'replace' | 'disable'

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
  const policyFailed = isBlockingQueryError(policy)
  const requiredByOrganization = !policyFailed && policy.data?.isEnforced === true
  const hasPassword = passwordAccount.data === true

  const startSetup = useStartTwoFactorSetup()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const enrollment = startSetup.data ?? null

  const closeDialog = () => {
    setDialog(null)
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
        onSuccess: () => setDialog('setup'),
        onError: (error) =>
          toast.error("Couldn't start two-factor setup", {
            description: describeTwoFactorError(error, '') || undefined,
          }),
      }
    )
  }

  /** Whether the account has a password decides what the modals ask for, so never guess it. */
  const passwordUnknown = passwordAccount.data === undefined
  /** Wait for the policy before offering Turn off, so it never flashes and disappears or shows on a failed load. */
  const policyPending = Boolean(organizationId) && !policy.data

  return (
    <>
      <SettingsRow label='Two-factor authentication' description={enabled ? 'On' : undefined}>
        {passwordAccount.isError && passwordUnknown ? (
          <SettingsQueryErrorState
            error={passwordAccount.error}
            fallback="Couldn't load your sign-in methods. Try again."
            isRetrying={passwordAccount.isFetching}
            onRetry={() => void passwordAccount.refetch()}
          />
        ) : enabled ? (
          <>
            {policyFailed ? (
              <Chip
                variant='border-shadow'
                leftIcon={RefreshCw}
                onClick={() => void policy.refetch()}
              >
                {policy.isFetching ? 'Retrying…' : 'Try again'}
              </Chip>
            ) : requiredByOrganization ? (
              <span className='text-caption text-[var(--text-muted)]'>
                Required by your organization
              </span>
            ) : null}
            <SettingsRowActions
              subject='two-factor authentication'
              actions={[
                ...(policyFailed || policyPending || requiredByOrganization
                  ? []
                  : [
                      {
                        label: 'Turn off',
                        icon: Ban,
                        destructive: true,
                        disabled: passwordUnknown,
                        onSelect: () => setDialog('disable'),
                      },
                    ]),
                {
                  label: 'Change app',
                  icon: Phone,
                  disabled: passwordUnknown,
                  onSelect: () => setDialog('replace'),
                },
                {
                  label: 'New backup codes',
                  icon: KeySquare,
                  disabled: passwordUnknown,
                  onSelect: () => setDialog('regenerate'),
                },
              ]}
            />
          </>
        ) : (
          <Chip
            variant='border-shadow'
            onClick={handleSetUp}
            disabled={passwordUnknown || startSetup.isPending}
          >
            {startSetup.isPending && !dialog ? 'Setting up…' : 'Set up'}
          </Chip>
        )}
      </SettingsRow>

      {dialog === 'setup' && (
        <SetupModal enrollment={enrollment} startSetup={startSetup} onClose={closeDialog} />
      )}
      {(dialog === 'regenerate' || dialog === 'replace' || dialog === 'disable') && (
        <StepUpModal action={dialog} hasPassword={hasPassword} onClose={closeDialog} />
      )}
    </>
  )
}

interface SetupModalProps {
  /** Null until the password step (when the account has a password) creates one. */
  enrollment: TwoFactorEnrollment | null
  startSetup: ReturnType<typeof useStartTwoFactorSetup>
  onClose: () => void
}

function SetupModal({ enrollment, startSetup, onClose }: SetupModalProps) {
  const confirmSetup = useConfirmTwoFactorSetup()
  const [password, setPassword] = useState('')
  const codeFieldRef = useRef<HTMLDivElement>(null)
  const busy = startSetup.isPending || confirmSetup.isPending

  const handlePassword = () => {
    if (!password || busy) return
    startSetup.mutate(
      { password },
      {
        onSuccess: () => focusCodeField(codeFieldRef),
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
        <ConfirmNewSecret
          enrollment={enrollment}
          confirmSetup={confirmSetup}
          codeFieldRef={codeFieldRef}
          confirmLabel='Turn on'
          successMessage='Two-factor authentication is on'
          onClose={onClose}
        />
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
                  ? describeTwoFactorError(startSetup.error, "Couldn't start setup. Try again.")
                  : undefined
              }
            />
          </ChipModalBody>
          <ChipModalFooter
            onCancel={onClose}
            cancelDisabled={busy}
            primaryAction={{
              label: startSetup.isPending ? 'Checking…' : 'Continue',
              onClick: handlePassword,
              disabled: !password || busy,
            }}
          />
        </>
      )}
    </ChipModal>
  )
}

/** The modal focuses its first field only on open; a code field that arrives later needs a hand. */
function focusCodeField(ref: RefObject<HTMLDivElement | null>) {
  requestAnimationFrame(() => ref.current?.querySelector('input')?.focus())
}

interface ConfirmNewSecretProps {
  enrollment: TwoFactorEnrollment
  confirmSetup: ReturnType<typeof useConfirmTwoFactorSetup>
  codeFieldRef: RefObject<HTMLDivElement | null>
  /** Shown above the QR code when the step needs more than the usual instructions. */
  notice?: string
  confirmLabel: string
  successMessage: string
  /** False once the old factor is gone, so the only way out is finishing the step. */
  cancellable?: boolean
  onClose: () => void
}

/**
 * Shows a newly minted secret and proves it with its first code. This is the only settings step
 * that verifies a code with a session; the server refuses that once the secret is proven.
 */
function ConfirmNewSecret({
  enrollment,
  confirmSetup,
  codeFieldRef,
  notice,
  confirmLabel,
  successMessage,
  cancellable = true,
  onClose,
}: ConfirmNewSecretProps) {
  const [code, setCode] = useState('')
  const busy = confirmSetup.isPending

  const handleConfirm = () => {
    if (code.length !== TOTP_CODE_LENGTH || busy) return
    confirmSetup.mutate(
      { code },
      {
        onSuccess: () => {
          toast.success(successMessage)
          onClose()
        },
        onError: () => setCode(''),
      }
    )
  }

  return (
    <>
      <ChipModalBody>
        <EnrollmentDetails enrollment={enrollment} />
        {/* Beside the code field, which takes focus and scrolls the body, so it stays in view. */}
        {notice && <p className='px-2 text-sm text-[var(--text-error)]'>{notice}</p>}
        <div ref={codeFieldRef} className='contents'>
          <ChipModalField
            type='input'
            title='Authentication code'
            placeholder='Enter 6-digit code'
            value={code}
            onChange={(value) => {
              setCode(normalizeTotpCode(value))
              confirmSetup.reset()
            }}
            inputMode='numeric'
            autoComplete='one-time-code'
            mono
            disabled={busy}
            error={
              confirmSetup.error
                ? describeTwoFactorError(confirmSetup.error, "Couldn't verify the code. Try again.")
                : undefined
            }
          />
        </div>
      </ChipModalBody>
      <ChipModalFooter
        {...(cancellable
          ? { onCancel: onClose, cancelDisabled: busy }
          : { hideCancel: true as const })}
        primaryAction={{
          label: busy ? 'Verifying…' : confirmLabel,
          onClick: handleConfirm,
          disabled: code.length !== TOTP_CODE_LENGTH || busy,
        }}
      />
    </>
  )
}

function EnrollmentDetails({ enrollment }: { enrollment: TwoFactorEnrollment }) {
  const secret = readTotpSecret(enrollment.totpURI)
  return (
    <>
      <div className='flex flex-col gap-3'>
        <ChipModalDescription>
          Scan this QR code with your authenticator app, then enter the 6-digit code it shows.
        </ChipModalDescription>
        <TwoFactorQrCode
          uri={enrollment.totpURI}
          className='size-44 self-center rounded-lg border border-[var(--border)]'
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
  return (
    <ChipModalField
      type='custom'
      title='Backup codes'
      titleActions={<CopyButton value={codes.join('\n')} label='Copy backup codes' />}
      hint={BACKUP_CODES_HINT}
    >
      <ul className='grid grid-cols-2 gap-x-4 gap-y-0.5 rounded-md bg-[var(--surface-5)] p-2 font-mono text-sm text-[var(--text-primary)]'>
        {codes.map((backupCode) => (
          <li key={backupCode}>{backupCode}</li>
        ))}
      </ul>
    </ChipModalField>
  )
}

type StepUpAction = 'regenerate' | 'replace' | 'disable'

const STEP_UP_TITLES: Record<StepUpAction, string> = {
  regenerate: 'Regenerate backup codes',
  replace: 'Change authenticator app',
  disable: 'Turn off two-factor authentication',
}

const STEP_UP_NOTICES: Record<StepUpAction, string | null> = {
  regenerate: 'Your current backup codes will stop working.',
  replace: 'Your current authenticator app and backup codes stop working when you continue.',
  disable: null,
}

const STEP_UP_LABELS: Record<StepUpAction, string> = {
  regenerate: 'Regenerate',
  replace: 'Continue',
  disable: 'Turn off',
}

const STEP_UP_PENDING_LABELS: Record<StepUpAction, string> = {
  regenerate: 'Regenerating…',
  replace: 'Checking…',
  disable: 'Turning off…',
}

const STEP_UP_FAILURES: Record<StepUpAction, string> = {
  regenerate: "Couldn't regenerate backup codes. Try again.",
  replace: "Couldn't change your authenticator app. Try again.",
  disable: "Couldn't turn off two-factor authentication. Try again.",
}

interface StepUpModalProps {
  action: StepUpAction
  hasPassword: boolean
  onClose: () => void
}

/** Asks for a current code (and the password, when there is one) before replacing or removing. */
function StepUpModal({ action, hasPassword, onClose }: StepUpModalProps) {
  const disable = useDisableTwoFactor()
  const regenerate = useRegenerateBackupCodes()
  const replace = useReplaceAuthenticatorApp()
  const confirmSetup = useConfirmTwoFactorSetup()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const newCodes = regenerate.data
  const replacement = replace.data
  const codeFieldRef = useRef<HTMLDivElement>(null)

  const mutation = action === 'disable' ? disable : action === 'replace' ? replace : regenerate
  const busy = mutation.isPending || confirmSetup.isPending
  const title = STEP_UP_TITLES[action]
  const trimmedCode = normalizeStepUpCode(code)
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
    if (action === 'replace') {
      replace.mutate(variables, {
        onSuccess: () => focusCodeField(codeFieldRef),
      })
      return
    }
    regenerate.mutate(variables)
  }

  /**
   * Once a replacement secret or new backup codes exist, the old factor no longer works and these
   * codes are shown nowhere else, so the dialog only closes through Finish or Done.
   */
  const holdsOneTimeCodes = Boolean(replacement || newCodes)

  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      srTitle={title}
      dismissDisabled={busy || holdsOneTimeCodes}
    >
      <ChipModalHeader onClose={onClose} closeDisabled={holdsOneTimeCodes}>
        {title}
      </ChipModalHeader>
      {replacement ? (
        <ConfirmNewSecret
          enrollment={replacement}
          confirmSetup={confirmSetup}
          codeFieldRef={codeFieldRef}
          notice='Your old authenticator stops working now. Finish this step to use the new one. Until then, only the backup codes below sign you in.'
          confirmLabel='Finish'
          successMessage='Your new authenticator app is set up'
          cancellable={false}
          onClose={onClose}
        />
      ) : newCodes ? (
        <>
          <ChipModalBody>
            <BackupCodes codes={newCodes} />
          </ChipModalBody>
          <ChipModalFooter hideCancel primaryAction={{ label: 'Done', onClick: onClose }} />
        </>
      ) : (
        <>
          <ChipModalBody>
            {STEP_UP_NOTICES[action] && (
              <ChipModalDescription>{STEP_UP_NOTICES[action]}</ChipModalDescription>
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
                ? describeTwoFactorError(mutation.error, STEP_UP_FAILURES[action])
                : null}
            </ChipModalError>
          </ChipModalBody>
          <ChipModalFooter
            onCancel={onClose}
            cancelDisabled={busy}
            primaryAction={{
              label: busy ? STEP_UP_PENDING_LABELS[action] : STEP_UP_LABELS[action],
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
