const BYTES_PER_MB = 1024 * 1024

interface SizedFile {
  name: string
  size?: number
}

interface SizeBudget {
  /** Largest single file the field accepts. */
  maxFileBytes: number
  /** Largest combined size of every file on the field, when it has one. */
  maxTotalBytes?: number
}

interface BudgetResult<T> {
  admitted: T[]
  /** Why the first rejected file was turned away, or null when every file fits. */
  rejection: string | null
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / BYTES_PER_MB)}MB`
}

/**
 * Admits candidate files, in order, while each fits the per-file cap and the running total
 * (the files already on the field plus those admitted so far) stays within the total cap.
 * A file over either cap is skipped; later, smaller files can still fit.
 */
export function admitWithinSizeBudget<T extends SizedFile>(
  existing: readonly SizedFile[],
  candidates: readonly T[],
  budget: SizeBudget
): BudgetResult<T> {
  const maxFileBytes =
    budget.maxTotalBytes === undefined
      ? budget.maxFileBytes
      : Math.min(budget.maxFileBytes, budget.maxTotalBytes)
  let totalBytes = existing.reduce((sum, file) => sum + (file.size ?? 0), 0)
  const admitted: T[] = []
  let rejection: string | null = null

  for (const file of candidates) {
    const size = file.size ?? 0
    if (size > maxFileBytes) {
      rejection ??= `${file.name} exceeds the maximum file size of ${formatMegabytes(maxFileBytes)}`
      continue
    }
    if (budget.maxTotalBytes !== undefined && totalBytes + size > budget.maxTotalBytes) {
      rejection ??= `${file.name} would bring these files past the ${formatMegabytes(budget.maxTotalBytes)} total limit`
      continue
    }
    totalBytes += size
    admitted.push(file)
  }

  return { admitted, rejection }
}
