/**
 * The registry's literal lengths and counts as numbers, for code that needs a registry value where CSS
 * cannot reach: a Base UI positioner's offset, a virtualizer's row estimate, a terminal's font size.
 * `bun scripts/sync-registry.ts` writes it to `packages/emcn/src/styles/registry.ts`, and
 * check:platform-design fails when that file no longer matches `system.css`.
 */
export function registryMirror(css: string): string {
  const root = css.slice(css.indexOf('[data-emcn] {'), css.indexOf('\n}\n') + 2)
  const entries: string[] = []
  for (const [, name, raw] of root.matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)) {
    const value = raw.trim()
    const length = value.match(/^((?:\d*\.)?\d+)(rem|px)$/)
    const count = value.match(/^-?(?:\d*\.)?\d+$/)
    if (!length && !count) continue
    const pixels = length ? Number(length[1]) * (length[2] === 'rem' ? 16 : 1) : Number(value)
    const key = name.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase())
    entries.push(`  ${key}: ${pixels},`)
  }
  return `/**
 * Generated from system.css by \`bun scripts/sync-registry.ts\`; do not edit. The registry's literal
 * lengths in pixels at the root font size, and its counts, for APIs that take a number.
 */
export const registry = {
${entries.join('\n')}
} as const
`
}
