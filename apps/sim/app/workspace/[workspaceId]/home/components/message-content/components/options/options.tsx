import { Chip, OverflowText } from '@sim/emcn'
import type { OptionItem } from '@/app/workspace/[workspaceId]/home/types'

interface OptionsProps {
  items: OptionItem[]
  onSelect?: (id: string) => void
}

export function Options({ items, onSelect }: OptionsProps) {
  if (items.length === 0) return null

  return (
    <div className='flex flex-wrap gap-[2px]'>
      {items.map((item) => (
        <Chip
          key={item.id}
          type='button'
          size='sm'
          onClick={() => onSelect?.(item.id)}
          className='max-w-full'
        >
          <OverflowText label={item.label} focusTarget='nearest-interactive' />
        </Chip>
      ))}
    </div>
  )
}
