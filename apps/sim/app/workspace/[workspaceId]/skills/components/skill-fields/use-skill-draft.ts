'use client'

import { useState } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { toastError } from '@/lib/api/client/error-toast'
import {
  isSkillNameConflictError,
  type ParsedSkill,
  parseSkillMarkdown,
  validateSkillName,
} from '@/app/workspace/[workspaceId]/skills/components/utils'

type SkillDraft = Pick<ParsedSkill, 'name' | 'description' | 'content'>
type SkillDraftErrors = Partial<Record<keyof SkillDraft, string>>

const EMPTY_DRAFT: SkillDraft = { name: '', description: '', content: '' }

/**
 * The draft every skill editor holds: the three fields, their errors, and a seed that remounts the
 * seed-once Content editor whenever the fields are set programmatically (a load, an import, a
 * SKILL.md paste, a discard).
 */
export function useSkillDraft() {
  const [draft, setDraft] = useState<SkillDraft>(EMPTY_DRAFT)
  const [errors, setErrors] = useState<SkillDraftErrors>({})
  const [contentSeed, setContentSeed] = useState(0)

  const seed = (source: SkillDraft = EMPTY_DRAFT) => {
    setDraft({ name: source.name, description: source.description, content: source.content })
    setErrors({})
    setContentSeed((value) => value + 1)
  }

  const edit = (field: keyof SkillDraft, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current))
  }

  /** Shows each field's error and returns whether the draft can be saved. */
  const validate = (): boolean => {
    const next: SkillDraftErrors = {}
    const nameError = validateSkillName(draft.name)
    if (nameError) next.name = nameError
    if (!draft.description.trim()) next.description = 'Description is required'
    if (!draft.content.trim()) next.content = 'Content is required'
    setErrors(next)
    return Object.keys(next).length === 0
  }

  /**
   * Pasting a full SKILL.md destructures it into the fields. Gated on a real YAML `name:` key so a
   * stray `---` or heading-only snippet pastes as ordinary content.
   */
  const pasteContent = (text: string): boolean => {
    const parsed = parseSkillMarkdown(text)
    if (!parsed.nameFromFrontmatter) return false
    seed(parsed)
    return true
  }

  /** A taken name lands on the Name field; anything else is a "Couldn't …" toast. */
  const failSave = (error: unknown, toastTitle: string) => {
    if (isSkillNameConflictError(error)) {
      setErrors({ name: getErrorMessage(error, 'This skill name is already taken') })
    } else {
      toastError(toastTitle, error)
    }
  }

  return { draft, errors, contentSeed, seed, edit, validate, pasteContent, failSave }
}

export type SkillDraftState = ReturnType<typeof useSkillDraft>
