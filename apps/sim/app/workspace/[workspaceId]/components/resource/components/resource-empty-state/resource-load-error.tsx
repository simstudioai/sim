import { Chip } from '@sim/emcn'
import { InlineNotice } from '@/components/ui/inline-notice'

interface ResourceLoadErrorProps {
  message: string
  onRetry: () => void
}

/** What a resource table shows when its first page failed to load. */
export function ResourceLoadError({ message, onRetry }: ResourceLoadErrorProps) {
  return (
    <div className='mx-auto w-full max-w-[42rem] p-6'>
      <InlineNotice
        announce='alert'
        intent='danger'
        message={message}
        action={
          <Chip type='button' size='sm' onClick={onRetry}>
            Retry
          </Chip>
        }
      />
    </div>
  )
}
