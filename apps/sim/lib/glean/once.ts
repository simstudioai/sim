/** Keeps one answer until asked for a new one. A failure, which may pass, is not kept. */
export function remember<T>(ask: () => Promise<T>) {
  let kept: Promise<T> | undefined
  const refresh = (): Promise<T> => {
    const asked = ask().catch((error: unknown) => {
      if (kept === asked) kept = undefined
      throw error
    })
    kept = asked
    return asked
  }
  return { refresh, get: () => kept ?? refresh(), isKept: () => kept !== undefined }
}

/** Asks once and keeps the answer, but not a failure. */
export function once<T>(ask: () => Promise<T>): () => Promise<T> {
  return remember(ask).get
}
