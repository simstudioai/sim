/** The name a meeting has until it is given one: by its owner, its calendar event or its summary. */
export function automaticTitle({
  startedAt,
  timeZone,
}: {
  startedAt: Date
  timeZone: string
}): string {
  // Apart, because runtimes join a date and a time differently and this is compared with later.
  const date = startedAt.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone })
  const time = startedAt.toLocaleTimeString('en-US', { timeStyle: 'short', timeZone })
  return `Meeting on ${date}, ${time}`
}
