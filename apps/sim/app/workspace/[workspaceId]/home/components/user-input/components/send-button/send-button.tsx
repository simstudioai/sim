'use client'

import React from 'react'
import { ComposerActionButton } from '@sim/emcn'
import { ArrowUp, StopFilled } from '@sim/emcn/icons'

/** The send circle keeps its fill when disabled and dims to 40% instead. */
const SEND_BUTTON_CLASS = 'disabled:opacity-40'

interface SendButtonProps {
  isSending: boolean
  canSubmit: boolean
  onSubmit: () => void
  onStopGeneration: () => void
}

export const SendButton = React.memo(function SendButton({
  isSending,
  canSubmit,
  onSubmit,
  onStopGeneration,
}: SendButtonProps) {
  if (isSending) {
    return (
      <ComposerActionButton
        onClick={onStopGeneration}
        size='lg'
        className={SEND_BUTTON_CLASS}
        title='Stop generation'
        aria-label='Stop generation'
      >
        <StopFilled className='block size-[14px] fill-white dark:fill-black' />
      </ComposerActionButton>
    )
  }
  return (
    <ComposerActionButton
      onClick={onSubmit}
      aria-label='Send message'
      disabled={!canSubmit}
      size='lg'
      className={SEND_BUTTON_CLASS}
    >
      <ArrowUp className='block size-[16px] text-white dark:text-black' />
    </ComposerActionButton>
  )
})
