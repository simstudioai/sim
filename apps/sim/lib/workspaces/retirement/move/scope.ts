/** Where a move takes its items, and who owns them afterwards. */
export interface MoveScope {
  sourceWorkspaceId: string
  targetWorkspaceId: string
  /** The target workspace's billing owner. */
  ownerId: string
}

/**
 * The first name the target workspace has free: `nameFor(1)`, the item's own, then its numbered
 * copies. The old workspace is read-only, so a clash there could not be renamed away first.
 */
export async function freeName(
  nameFor: (copy: number) => string,
  isTaken: (name: string) => Promise<boolean>
): Promise<string> {
  for (let copy = 1; ; copy += 1) {
    const name = nameFor(copy)
    if (!(await isTaken(name))) return name
  }
}
