import { MeetingsHeader } from '@/app/(site)/o/[organizationId]/meetings/components/meetings-header'

/** The meeting page's header while the meeting loads; its actions depend on the meeting. */
export default function MeetingLoading() {
  return (
    <div inert aria-busy className='flex h-dvh flex-col bg-[var(--bg)]'>
      <MeetingsHeader>
        <span className='text-[var(--text-muted)]'>Meetings</span>
        <span aria-hidden className='text-[var(--text-muted)]'>
          /
        </span>
        <span>…</span>
      </MeetingsHeader>
    </div>
  )
}
