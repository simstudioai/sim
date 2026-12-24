const PAGE_KEYS = ['f', 'e', 'p', 'g'] as const

/**
 * A browser key the page gets first, named by the key as the browser preload reports it: Sim
 * finds (Mod+F), attaches the page to chat (Mod+E), prints (Mod+P) or steps its find (Mod+G)
 * only when the page leaves the key alone. The preload and main both read this list, so a key
 * cannot be reported on one side and ignored on the other.
 */
export type PageKey = (typeof PAGE_KEYS)[number]

/** Whether `key` is one of the {@link PageKey}s. */
export function isPageKey(key: unknown): key is PageKey {
  return PAGE_KEYS.includes(key as PageKey)
}
