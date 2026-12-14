import { LoadingStatus } from '@/app/(site)/o/[organizationId]/meetings/components/loading-status'

export default function MeetingWindowLoading() {
  return (
    <div className='flex h-dvh bg-[var(--bg)]'>
      <LoadingStatus>Loading meeting…</LoadingStatus>
    </div>
  )
}
