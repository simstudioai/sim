const GLEAN_LINK = /https?:\/\/(?:[\w-]+\.)*glean\.com(?!\.?[\w-])/i

/** Whether a host is one of Glean's, whose pages only open for someone who still has Glean. */
export function isGleanHost(hostname: string): boolean {
  return hostname === 'glean.com' || hostname.endsWith('.glean.com')
}

/** Whether a text has a link to a page of Glean in it. */
export function linksToGlean(text: string): boolean {
  return GLEAN_LINK.test(text)
}
