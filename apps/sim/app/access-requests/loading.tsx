import { LoadingStatus } from '@/components/ui'

export default function AccessRequestsLoading() {
  return (
    <main className='flex h-dvh bg-[var(--bg)] p-6'>
      <LoadingStatus>Loading requests…</LoadingStatus>
    </main>
  )
}
