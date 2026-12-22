import { LoadingStatus } from '@/components/ui/loading-status'

export default function ResumeLoading() {
  return (
    <div className='flex min-h-dvh p-6'>
      <LoadingStatus>Loading execution</LoadingStatus>
    </div>
  )
}
