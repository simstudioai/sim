/** A count with its noun, such as `1 item` or `3 workspaces`. */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** A count of people, such as `1 person` or `3 people`. */
export function formatPeople(count: number): string {
  return count === 1 ? '1 person' : `${count} people`
}

/** Where a grant applies, such as `Everywhere` or `2 workspaces`. */
export function formatPlaces(appliesEverywhere: boolean, workspaceCount: number): string {
  if (appliesEverywhere) return 'Everywhere'
  return workspaceCount === 0 ? 'Nowhere' : plural(workspaceCount, 'workspace')
}
