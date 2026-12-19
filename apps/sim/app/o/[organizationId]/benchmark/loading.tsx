import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'

export default function BenchmarkLoading() {
  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <div className={PAGE_HEADER_BAR}>
        <div className={HEADER_ACTION_CLUSTER} />
      </div>
      <div className='mx-auto w-full max-w-chat px-6 pt-8'>
        <h1 className='text-lg text-[var(--text-primary)]'>Benchmark</h1>
        <p role='status' className='mt-4 text-small text-[var(--text-muted)]'>
          Loading benchmarks...
        </p>
      </div>
    </div>
  )
}
