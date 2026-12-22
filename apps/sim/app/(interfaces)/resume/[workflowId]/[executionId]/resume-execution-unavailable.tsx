import { ReturnHomeLink } from '@/components/status-page/return-home-link'

export function ResumeExecutionUnavailable() {
  return (
    <div className='flex flex-1 items-center justify-center p-6'>
      <div className='max-w-[400px] text-center'>
        <h1 className='mb-2 text-lg font-medium tracking-[-0.02em] text-[var(--text-primary)]'>
          Execution not found
        </h1>
        <p className='mb-6 text-sm text-[var(--text-muted)]'>It may have already completed.</p>
        <ReturnHomeLink />
      </div>
    </div>
  )
}
