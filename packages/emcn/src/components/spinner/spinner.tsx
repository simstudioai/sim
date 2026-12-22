/**
 * Work in progress beside its own label: one ring in two tones, a quiet track with the moving arc
 * in text ink. Hidden from assistive technology, since the label beside it carries the meaning.
 */
export function Spinner() {
  return (
    <span
      aria-hidden='true'
      className='block size-[14px] shrink-0 animate-spin rounded-full border-2 border-[var(--border)]/50 border-t-[var(--text-primary)] [animation-duration:800ms] motion-reduce:animate-none'
    />
  )
}
