'use client'

import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { Check } from '@sim/emcn/icons'
import {
  type ImportedSection,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'

interface ConnectModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sections: ImportedSection[]
  isConnecting: boolean
  error: string | null
  onConnect: () => void
  /**
   * Gives up on signing in. A window that still finishes connects Glean, but starts nothing here.
   * Closing the dialog any other way leaves the sign-in to carry on.
   */
  onCancel: () => void
}

/** What Sim will read, said before the person leaves for Glean's own page. */
export function ConnectModal({
  open,
  onOpenChange,
  sections,
  isConnecting,
  error,
  onConnect,
  onCancel,
}: ConnectModalProps) {
  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Connect Glean' size='sm'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Connect Glean</ChipModalHeader>
      <ChipModalBody>
        <div className='flex flex-col gap-4 px-2 text-sm text-[var(--text-body)]'>
          <p className='text-pretty'>
            Sim signs in to Glean as you and only reads. It imports only what you choose in the next
            step.
          </p>
          <ul className='flex flex-col gap-2'>
            {sections.map((section) => (
              <li key={section} className='flex items-center gap-2'>
                <Check className='size-[14px] shrink-0 text-[var(--text-icon)]' />
                {SECTION_COPY[section].reads}
              </li>
            ))}
          </ul>
          <p className='text-caption text-pretty text-[var(--text-muted)]'>
            Glean opens in a new window. Sim stays connected so it can keep what you import up to
            date. You can disconnect any time.
          </p>
        </div>
        <ChipModalError>{error && `Glean didn't connect. ${error}`}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onCancel}
        primaryAction={{
          label: isConnecting ? 'Waiting for Glean...' : error ? 'Try again' : 'Continue to Glean',
          onClick: onConnect,
          disabled: isConnecting,
        }}
      />
    </ChipModal>
  )
}
