import { getBlockDisplay, getLatestBlockDisplay } from '@/blocks/display'
import type { BlockDisplay } from '@/blocks/types'

/**
 * Resolves the block a copilot `read` call targets when the path references a
 * component schema or organization custom block, so tool rows can show the
 * block's display name and brand icon instead of its raw type id. Returns
 * undefined for every other path, leaving generic read-target labeling
 * untouched.
 */
export function getReadTargetBlock(path: string | undefined): BlockDisplay | undefined {
  if (!path) return undefined
  const segments = path.trim().split('/').filter(Boolean)

  if (segments[0] === 'organization' && segments[1] === 'custom-blocks' && segments.length === 3) {
    return getBlockDisplay(segments[2].replace(/\.json$/, ''))
  }

  if (segments[0] !== 'components' || segments.length < 3) return undefined
  if (segments[1] === 'blocks' && segments.length === 3) {
    return getBlockDisplay(segments[2].replace(/\.json$/, ''))
  }
  if (segments[1] === 'integrations') {
    return getLatestBlockDisplay(segments[2])
  }
  return undefined
}
