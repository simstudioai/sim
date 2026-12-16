import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** The frontend contract, where every `check:platform-design` and `check:platform-css` rule is stated. */
export const PLATFORM_CONTRACT = 'apps/sim/app/(product)/AGENTS.md'

/** A heading's GitHub anchor. */
export function headingAnchor(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
}

/**
 * Where `rule` is documented, as `file#anchor`: the contract section that names it in backticks,
 * else the contract itself.
 */
export function ruleDocumentation(root: string, rule: string): string {
  const full = path.join(root, PLATFORM_CONTRACT)
  if (!existsSync(full)) return PLATFORM_CONTRACT
  let heading = ''
  for (const line of readFileSync(full, 'utf8').split('\n')) {
    if (/^#{1,6}\s/.test(line)) heading = line.replace(/^#+\s*/, '')
    if (line.includes(`\`${rule}\``))
      return heading ? `${PLATFORM_CONTRACT}#${headingAnchor(heading)}` : PLATFORM_CONTRACT
  }
  return PLATFORM_CONTRACT
}
