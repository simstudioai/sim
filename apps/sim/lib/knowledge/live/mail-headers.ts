/** The address in a From header, such as `Ada <ada@example.com>`. */
export function mailAddress(from: string): string {
  /** Past the last `>` no address can close, and each `<` there would scan to the end for one. */
  const closed = from.slice(0, from.lastIndexOf('>') + 1)
  return (closed.match(/<([^>]+)>/)?.[1] ?? from).trim()
}

/**
 * A mailbox with its address in angle brackets, matched against trimmed text. A name runs up to the
 * first `"` or `<`, so a run of spaces has one way to match and is never rescanned.
 */
const NAMED_MAILBOX = /^"?([^"<]*)(?:"\s*)?<([^>]+)>$/

/** The display name, or else the address, of each mailbox in an address-list header. */
export function mailParticipants(value: string): string[] {
  return (value.match(/(?:"[^"]*"|[^,])+/g) ?? []).flatMap((entry) => {
    const mailbox = entry.trim()
    const named = NAMED_MAILBOX.exec(mailbox)
    const label = named ? named[1].trim() || named[2].trim() : mailbox
    return label ? [label] : []
  })
}
