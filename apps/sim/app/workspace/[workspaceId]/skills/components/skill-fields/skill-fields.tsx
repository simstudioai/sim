'use client'

import { chipFieldSurfaceClass, ChipInput, ChipTextarea, cn } from '@sim/emcn'
import dynamic from 'next/dynamic'
import { SettingsField } from '@/components/settings/settings-field'
import { SKILL_DESCRIPTION_MAX_LENGTH } from '@/lib/api/contracts/skills'
import type { SkillDraftState } from '@/app/workspace/[workspaceId]/skills/components/skill-fields/use-skill-draft'

const RichMarkdownField = dynamic(
  () =>
    import('@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/rich-markdown-field').then(
      (m) => m.RichMarkdownField
    ),
  {
    ssr: false,
    loading: () => <div className={cn('min-h-65', chipFieldSurfaceClass)} />,
  }
)

interface SkillFieldsProps {
  skill: SkillDraftState
  workspaceId: string
  /** Keys the seed-once Content editor to the skill it edits. */
  contentKeyPrefix?: string
  disabled?: boolean
  /** Why the skill can't be edited; shown under Name in place of its format hint. */
  readOnlyReason?: string | null
  /** Caps Content's height where the fields sit in a dialog. */
  contentMaxHeight?: number
}

/**
 * A skill's Name, Description and Content, as the create and detail pages and the canvas dialog
 * all edit them. Pasting a full SKILL.md into Content fills every field from its frontmatter.
 */
export function SkillFields({
  skill,
  workspaceId,
  contentKeyPrefix = 'new',
  disabled = false,
  readOnlyReason,
  contentMaxHeight,
}: SkillFieldsProps) {
  const { draft, errors, contentSeed, edit, pasteContent } = skill
  return (
    <>
      <SettingsField
        label='Name'
        htmlFor='skill-name'
        required
        error={errors.name}
        hint={readOnlyReason ?? (disabled ? undefined : 'Lowercase letters, numbers, and hyphens')}
      >
        <ChipInput
          id='skill-name'
          value={draft.name}
          onChange={(event) => edit('name', event.target.value)}
          placeholder='my-skill-name'
          autoComplete='off'
          data-lpignore='true'
          aria-required
          disabled={disabled}
          error={!!errors.name}
        />
      </SettingsField>
      <SettingsField
        label='Description'
        htmlFor='skill-description'
        required
        error={errors.description}
      >
        <ChipTextarea
          id='skill-description'
          rows={3}
          value={draft.description}
          onChange={(event) => edit('description', event.target.value)}
          placeholder='What this skill does and when to use it…'
          maxLength={SKILL_DESCRIPTION_MAX_LENGTH}
          autoComplete='off'
          data-lpignore='true'
          aria-required
          disabled={disabled}
          error={!!errors.description}
        />
      </SettingsField>
      <SettingsField label='Content' required error={errors.content}>
        <RichMarkdownField
          key={`${contentKeyPrefix}:${contentSeed}`}
          value={draft.content}
          onChange={(value) => edit('content', value)}
          placeholder='Skill instructions in markdown…'
          minHeight={260}
          maxHeight={contentMaxHeight}
          disabled={disabled}
          error={!!errors.content}
          required
          workspaceId={workspaceId}
          onPasteText={pasteContent}
        />
      </SettingsField>
    </>
  )
}
