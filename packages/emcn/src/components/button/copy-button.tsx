'use client'

import { Button } from '#emcn/components/button/button'
import { useClipboard } from '#emcn/components/feedback/use-clipboard'

interface CopyButtonProps {
  label: string
  text: string
  disabled?: boolean
}

/** Copies a value; the icon turns into a check for the shared feedback window. */
export function CopyButton({ label, text, disabled }: CopyButtonProps) {
  const { copied, copy } = useClipboard()
  return (
    <Button
      label={copied ? 'Copied' : label}
      iconLeft={copied ? 'I072' : 'I006'}
      size='sm'
      disabled={disabled}
      onClick={() => void copy(text)}
    />
  )
}
