import type { OrganizationSkill } from '@/lib/api/contracts/skills'
import { BUILTIN_SKILLS } from '@/lib/workflows/skills/builtin-skills'
import type { SkillOption } from '@/hooks/queries/skills'

/**
 * The organization `/` menu: the built-in templates, which carry no workspace, then every
 * workspace skill the organization list returned.
 */
export function organizationSkillOptions(skills: readonly OrganizationSkill[]): SkillOption[] {
  return [...BUILTIN_SKILLS.map(({ id, name }) => ({ id, name, workspaceId: null })), ...skills]
}
