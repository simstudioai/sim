/** How many managers above a person the chart and a change's manager chain walk. */
export const MAX_CHAIN_DEPTH = 25

/**
 * One walk over each person's proposed manager that visits each person once: who sits on a
 * reporting loop, and who is on one or reports up into one.
 */
function walkReportingLoops(managers: ReadonlyMap<string, string | null>) {
  const resolved = new Set<string>()
  const onLoop = new Set<string>()
  const cyclic = new Set<string>()
  for (const id of managers.keys()) {
    if (resolved.has(id)) continue
    const path: string[] = []
    const onPath = new Set<string>()
    let next: string | null = id
    while (next && !resolved.has(next) && !onPath.has(next)) {
      onPath.add(next)
      path.push(next)
      next = managers.get(next) ?? null
    }
    if (next !== null && onPath.has(next))
      for (const memberId of path.slice(path.indexOf(next))) onLoop.add(memberId)
    const reachesCycle = next !== null && (onPath.has(next) || cyclic.has(next))
    for (const memberId of path) {
      resolved.add(memberId)
      if (reachesCycle) cyclic.add(memberId)
    }
  }
  return { onLoop, cyclic }
}

/** Marks each person whose proposed reporting path enters a cycle, visiting each member once. */
export function findCyclicPaths(managers: ReadonlyMap<string, string | null>) {
  return walkReportingLoops(managers).cyclic
}

/** Everyone on a reporting loop, self-managers included, but not the people who report into one. */
export function findReportingLoopMembers(managers: ReadonlyMap<string, string | null>) {
  return walkReportingLoops(managers).onLoop
}
