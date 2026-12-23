import { LoadingStatus } from '@/components/ui/loading-status'

export default function ExtensionLoading() {
  return (
    <main className='flex h-dvh bg-[var(--bg)] p-6'>
      <LoadingStatus>Loading Sim…</LoadingStatus>
    </main>
  )
}
