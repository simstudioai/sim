import type { OrganizationSkill } from '@/lib/api/contracts/skills'
import { BUILTIN_SKILLS } from '@/lib/workflows/skills/builtin-skills'
import type { SkillOption } from '@/hooks/queries/skills'

/**
 * The organization `/` menu: the built-in templates, which carry no workspace, then every
 * workspace skill the organization list returned. Rollout-gated built-ins (the dashboard skill)
 * are excluded the same way the server skill lists exclude them.
 */
export function organizationSkillOptions(
  skills: readonly OrganizationSkill[],
  excludedBuiltinIds: readonly string[] = []
): SkillOption[] {
  return [
    ...BUILTIN_SKILLS.filter((skill) => !excludedBuiltinIds.includes(skill.id)).map(
      ({ id, name }) => ({ id, name, workspaceId: null })
    ),
    ...skills,
  ]
}
