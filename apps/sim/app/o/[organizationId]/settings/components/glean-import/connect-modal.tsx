'use client'

import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { Check } from '@sim/emcn/icons'
import { formatDay } from '@/app/o/[organizationId]/settings/components/glean-import/copy'

const READS = [
  'Your meeting notes',
  'Your Library and Canvas documents',
  'Documents shared with you',
]

interface ConnectModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  shutoffAt: string | null
  isConnecting: boolean
  error: string | undefined
  onConnect: () => void
}

/** What Sim will read, said before the person leaves for Glean's own page. */
export function ConnectModal({
  open,
  onOpenChange,
  shutoffAt,
  isConnecting,
  error,
  onConnect,
}: ConnectModalProps) {
  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      dismissDisabled={isConnecting}
      srTitle='Connect Glean'
      size='sm'
    >
      <ChipModalHeader onClose={() => onOpenChange(false)} closeDisabled={isConnecting}>
        Connect Glean
      </ChipModalHeader>
      <ChipModalBody>
        <div className='flex flex-col gap-4 px-2 text-[var(--text-body)] text-sm'>
          <p className='text-pretty'>
            Sim signs in to Glean as you and only reads. It imports only what you choose in the next
            step.
          </p>
          <ul className='flex flex-col gap-2'>
            {READS.map((item) => (
              <li key={item} className='flex items-center gap-2'>
                <Check className='size-[14px] shrink-0 text-[var(--text-icon)]' />
                {item}
              </li>
            ))}
          </ul>
          <p className='text-pretty text-[var(--text-muted)] text-caption'>
            Glean opens in a new window.
            {shutoffAt &&
              ` Sim stays connected until Glean shuts off on ${formatDay(shutoffAt)}, and you can disconnect any time.`}
          </p>
        </div>
        <ChipModalError>{error && `Glean didn't connect. ${error}`}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        cancelDisabled={isConnecting}
        primaryAction={{
          label: isConnecting ? 'Waiting for Glean...' : error ? 'Try again' : 'Continue to Glean',
          onClick: onConnect,
          disabled: isConnecting,
        }}
      />
    </ChipModal>
  )
}
