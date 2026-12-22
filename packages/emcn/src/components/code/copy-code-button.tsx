'use client'

import { useCopyToClipboard } from '../../hooks/use-copy-to-clipboard'
import { Check, Duplicate } from '../../icons'
import { cn } from '../../lib/cn'
import { Button } from '../button/button'

interface CopyCodeButtonProps {
  code: string
  className?: string
}

export function CopyCodeButton({ code, className }: CopyCodeButtonProps) {
  const { copied, copy } = useCopyToClipboard()

  return (
    <Button
      type='button'
      variant='ghost'
      onClick={() => copy(code)}
      className={cn('flex items-center gap-2 rounded px-1.5 py-0.5 text-caption', className)}
    >
      {copied ? <Check className='size-[16px]' /> : <Duplicate className='size-[16px]' />}
    </Button>
  )
}
