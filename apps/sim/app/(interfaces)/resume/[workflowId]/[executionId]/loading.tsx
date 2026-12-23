import { LoadingStatus } from '@/components/ui/loading-status'
import { ResumeFrame } from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-frame'

export default function ResumeLoading() {
  return (
    <ResumeFrame>
      <div className='flex flex-1 p-6'>
        <LoadingStatus>Loading execution…</LoadingStatus>
      </div>
    </ResumeFrame>
  )
}
