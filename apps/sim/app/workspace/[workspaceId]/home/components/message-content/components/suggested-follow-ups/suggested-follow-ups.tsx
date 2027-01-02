import { cn } from '@sim/emcn'
import { INTERACTION_CARD_ROW_CLASSES } from '@/app/workspace/[workspaceId]/home/components/message-content/components/interaction-card'

interface SuggestedFollowUp {
  /** The text a pick sends as the next message. */
  value: string
  label: string
}

interface SuggestedFollowUpsProps {
  items: readonly SuggestedFollowUp[]
  /** Sends a pick. Only the latest turn passes it; an earlier turn's suggestions are spent. */
  onSelect?: (value: string) => void
}

/**
 * The replies Sim suggests sending next, as numbered rows under a caption. Whether they arrive as
 * an `options` content block or an `<options>` tag, they draw here, and only on the latest turn:
 * without `onSelect` nothing renders, so a past turn never shows rows that do nothing.
 */
export function SuggestedFollowUps({ items, onSelect }: SuggestedFollowUpsProps) {
  if (!onSelect || items.length === 0) return null
  return (
    <div>
      <span className='block text-caption leading-4.5 text-[var(--text-muted)]'>
        Suggested follow-ups
      </span>
      <div className='mt-2 flex flex-col gap-0.5'>
        {items.map((item, i) => (
          <button
            key={`${i}:${item.value}`}
            type='button'
            onClick={() => onSelect(item.value)}
            className={cn(INTERACTION_CARD_ROW_CLASSES, 'hover-hover:bg-[var(--surface-hover)]')}
          >
            <span className='flex size-4 shrink-0 items-center justify-center text-sm text-[var(--text-icon)]'>
              {i + 1}
            </span>
            <span className='flex-1 text-sm text-[var(--text-primary)]'>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
