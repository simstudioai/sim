/** Tells an editor why a file they could otherwise change is read-only. */
export function FileEncodingNotice() {
  return (
    <p
      role='status'
      className='shrink-0 border-[var(--border)] border-b px-4 py-2 text-[var(--text-body)] text-small'
    >
      This file isn't UTF-8, so it's read-only here. Download it to edit.
    </p>
  )
}
