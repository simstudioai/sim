import { Skeleton } from '@sim/emcn'

const LAYOUT_SKELETON_STYLES = {
  'mothership-view': {
    content: 'mx-auto max-w-chat space-y-8',
    userRow: 'flex flex-col items-end gap-2 pt-4',
  },
  'copilot-view': {
    content: 'space-y-4',
    userRow: 'flex flex-col items-end gap-2 pt-2',
  },
} as const

interface MothershipChatSkeletonProps {
  layout?: 'mothership-view' | 'copilot-view'
}

/**
 * Skeleton content rendered inside MothershipChat's scroll area
 * while chat history is being fetched.
 */
export function MothershipChatSkeleton({
  layout = 'mothership-view',
}: MothershipChatSkeletonProps) {
  const styles = LAYOUT_SKELETON_STYLES[layout]

  return (
    <div className={styles.content}>
      <div className={styles.userRow}>
        <Skeleton className='h-[30px] w-[55%] rounded-md' />
      </div>

      <div className='space-y-2'>
        <Skeleton className='h-5 w-[90%] rounded-sm' />
        <Skeleton className='h-5 w-[75%] rounded-sm' />
        <Skeleton className='h-5 w-[82%] rounded-sm' />
        <Skeleton className='h-5 w-[40%] rounded-sm' />
      </div>

      <div className={styles.userRow}>
        <Skeleton className='h-[30px] w-[40%] rounded-md' />
      </div>

      <div className='space-y-2'>
        <Skeleton className='h-5 w-[85%] rounded-sm' />
        <Skeleton className='h-5 w-[70%] rounded-sm' />
        <Skeleton className='h-5 w-[60%] rounded-sm' />
      </div>
    </div>
  )
}
