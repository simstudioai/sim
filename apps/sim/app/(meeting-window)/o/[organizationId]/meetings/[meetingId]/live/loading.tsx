import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'

export default function MeetingWindowLoading() {
  return (
    <div className='flex h-dvh bg-[var(--bg)]'>
      <LoadingStatus>Loading meeting…</LoadingStatus>
    </div>
  )
}
