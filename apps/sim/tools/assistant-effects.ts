import assistantToolEffects from '@/tools/generated/assistant-tool-effects'
import type { ToolEffect } from '@/tools/types'

/**
 * The effect of a tool call Assistant reviews, or `undefined` when the tool is not
 * Assistant-reviewed. Answers `getToolMetadata(name)?.effect` for exactly the names whose metadata
 * carries `assistant`, unversioned names included, from a generated map of a few dozen entries
 * instead of the ~4 MB tool metadata, so every chat surface can ask it.
 */
export function getAssistantToolEffect(toolName: string): ToolEffect | undefined {
  return Object.hasOwn(assistantToolEffects, toolName) ? assistantToolEffects[toolName] : undefined
}
