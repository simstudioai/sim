'use client'

import { type ReactNode, useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { KeyRevealModal } from '@/app/workspace/[workspaceId]/settings/components/keys/key-reveal-modal'
import {
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  type ExpiryOption,
} from '@/app/workspace/[workspaceId]/settings/components/keys/utils'

interface CreateKeyInput {
  name: string
  /** The chosen `expiryOptions` value. */
  expiry: ExpiryOption
}

interface CreateKeyModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** What one key is called, such as `API key`; titles the modal and the reveal. */
  noun: string
  /** Fields above the name, such as the key type. */
  leading?: ReactNode
  /** Fields between the name and the expiry, such as scopes and access. */
  children?: ReactNode
  /** The lifetimes offered, or `null` for a key that never expires. */
  expiryOptions?: typeof EXPIRY_OPTIONS | null
  /** Whatever else Create waits on, such as at least one scope. */
  canCreate?: boolean
  /** Checks the trimmed name before creating; returns the error to show, if any. */
  validate?: (name: string) => string | null
  /** Creates the key and resolves to its secret. A thrown error's message is shown in the form. */
  onCreate: (input: CreateKeyInput) => Promise<string>
}

/**
 * The one create-a-key dialog: a name, the caller's scope fields, an expiry, then the one-time
 * reveal. Every key list in settings opens this; only the scope fields differ.
 */
export function CreateKeyModal({
  open,
  onOpenChange,
  noun,
  leading,
  children,
  expiryOptions = EXPIRY_OPTIONS,
  canCreate = true,
  validate,
  onCreate,
}: CreateKeyModalProps) {
  const [name, setName] = useState('')
  const [expiry, setExpiry] = useState<ExpiryOption>(DEFAULT_EXPIRY)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [secret, setSecret] = useState<string | null>(null)

  /**
   * Seeded when the modal opens, not at mount, so each open starts from a clean form. A caller
   * resets its own scope fields the same way, off its own previous `open`.
   */
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setName('')
      setExpiry(DEFAULT_EXPIRY)
      setError(null)
    }
  }

  const title = `Create ${noun}`
  const trimmedName = name.trim()
  const submittable = trimmedName !== '' && canCreate && !pending

  const handleCreate = async () => {
    if (!submittable) return
    const invalid = validate?.(trimmedName) ?? null
    if (invalid) {
      setError(invalid)
      return
    }
    setError(null)
    setPending(true)
    try {
      const created = await onCreate({ name: trimmedName, expiry })
      setSecret(created)
      onOpenChange(false)
    } catch (createError) {
      setError(getErrorMessage(createError, `Couldn't create ${noun}. Try again.`))
    } finally {
      setPending(false)
    }
  }

  const handleClose = () => {
    if (!pending) onOpenChange(false)
  }

  return (
    <>
      <ChipModal
        open={open}
        onOpenChange={(nextOpen) => {
          if (!pending) onOpenChange(nextOpen)
        }}
        dismissDisabled={pending}
        srTitle={title}
      >
        <ChipModalHeader onClose={handleClose}>{title}</ChipModalHeader>
        <ChipModalBody>
          {leading}
          <ChipModalField
            type='input'
            title='Name'
            value={name}
            onChange={(value) => {
              setName(value)
              if (error) setError(null)
            }}
            autoComplete='off'
            required
          />
          {children}
          {expiryOptions && (
            <ChipModalField
              type='dropdown'
              title='Expires'
              value={expiry}
              onChange={setExpiry}
              options={expiryOptions}
              align='start'
            />
          )}
          <input
            type='text'
            name='fakeusernameremembered'
            autoComplete='username'
            aria-hidden='true'
            className='pointer-events-none absolute -left-[9999px] opacity-0'
            tabIndex={-1}
            readOnly
          />
          <ChipModalError>{error}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={handleClose}
          primaryAction={{
            label: pending ? 'Creating…' : 'Create',
            onClick: () => void handleCreate(),
            disabled: !submittable,
          }}
        />
      </ChipModal>

      <KeyRevealModal noun={noun} secret={secret} onClose={() => setSecret(null)} />
    </>
  )
}
