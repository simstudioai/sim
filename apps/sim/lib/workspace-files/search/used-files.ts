/**
 * The files the returned hits' text came from: each hit file, and every file its indexed text was
 * rendered from (a generated document's contributors).
 */
export function hitFileIds(
  sources: readonly { identity: { fileId: string }; dependencies: readonly { fileId: string }[] }[],
  hits: readonly { fileId: string }[]
): string[] {
  const hitIds = new Set(hits.map((hit) => hit.fileId))
  return [
    ...hitIds,
    ...sources
      .filter((source) => hitIds.has(source.identity.fileId))
      .flatMap((source) => source.dependencies.map((dependency) => dependency.fileId)),
  ]
}
