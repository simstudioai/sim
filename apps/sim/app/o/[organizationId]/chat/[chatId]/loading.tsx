import { LoadingStatus } from '@/components/ui/loading-status'

export default function OrganizationChatLoading() {
  return (
    <div className='flex h-full min-h-0 flex-col bg-[var(--bg)]'>
      <LoadingStatus>Loading chat…</LoadingStatus>
    </div>
  )
}
