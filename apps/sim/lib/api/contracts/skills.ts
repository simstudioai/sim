import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const skillSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  userId: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  content: z.string(),
  /**
   * Whether the caller can edit, delete, and share the skill (explicit editor
   * or derived workspace admin). Always false for built-in template skills.
   */
  canEdit: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** True for built-in template skills, which are read-only and not stored in the DB. */
  readOnly: z.boolean().optional(),
})

export type Skill = z.output<typeof skillSchema>

/**
 * One entry of a skill's editor roster: a workspace admin (derived, always an
 * editor) or an explicitly added editor.
 */
const skillEditorSchema = z.object({
  id: z.string(),
  userId: z.string(),
  userName: z.string().nullable(),
  userEmail: z.string().nullable(),
  userImage: z.string().nullable(),
  isWorkspaceAdmin: z.boolean(),
})

export type SkillEditor = z.output<typeof skillEditorSchema>

export const skillNameSchema = z
  .string()
  .min(1, 'Skill name is required')
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Name must be kebab-case (e.g. my-skill)')
/** The longest description a skill may have; the editor's field enforces it too. */
export const SKILL_DESCRIPTION_MAX_LENGTH = 1024
export const skillDescriptionSchema = z
  .string()
  .min(1, 'Description is required')
  .max(SKILL_DESCRIPTION_MAX_LENGTH)
export const skillContentSchema = z
  .string()
  .min(1, 'Content is required')
  .max(50_000, 'Content is too large')

/**
 * One skill in an upsert. Creates (no `id`) require name/description/content;
 * updates (`id` set) are partial — omitted fields keep their current values
 * server-side, so a partial edit can never clobber a concurrent content edit.
 */
const skillUpsertItemSchema = z
  .object({
    id: z.string().min(1).optional(),
    name: skillNameSchema.optional(),
    description: skillDescriptionSchema.optional(),
    content: skillContentSchema.optional(),
  })
  .superRefine((item, ctx) => {
    if (item.id) return
    if (item.name === undefined) {
      ctx.addIssue({ code: 'custom', path: ['name'], message: 'Skill name is required' })
    }
    if (item.description === undefined) {
      ctx.addIssue({ code: 'custom', path: ['description'], message: 'Description is required' })
    }
    if (item.content === undefined) {
      ctx.addIssue({ code: 'custom', path: ['content'], message: 'Content is required' })
    }
  })

export const listSkillsQuerySchema = z.object({
  workspaceId: z.string().min(1),
})

const upsertSkillsBodySchema = z.object({
  skills: z.array(skillUpsertItemSchema),
  workspaceId: z.string().min(1),
  source: z.enum(['settings', 'tool_input']).optional(),
})

export const deleteSkillQuerySchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  source: z.enum(['settings', 'tool_input']).optional(),
})

/**
 * One skill as the organization Assistant's `/` menu lists it: only what the menu shows and what a
 * chosen skill's context carries. The body stays on the server, which reads it when the message runs.
 */
const organizationSkillSchema = z.object({
  id: z.string(),
  name: z.string(),
  workspaceId: z.string(),
  workspaceName: z.string(),
})

export type OrganizationSkill = z.output<typeof organizationSkillSchema>

/** The skills of every workspace in the organization that the caller can open, built-ins left out. */
export const listOrganizationSkillsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/skills',
  params: z.object({ id: organizationIdSchema }),
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      data: z.array(organizationSkillSchema),
    }),
  },
})

export const listSkillsContract = defineRouteContract({
  method: 'GET',
  path: '/api/skills',
  query: listSkillsQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      data: z.array(skillSchema),
    }),
  },
})

export const upsertSkillsContract = defineRouteContract({
  method: 'POST',
  path: '/api/skills',
  body: upsertSkillsBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      data: z.array(skillSchema),
    }),
  },
})

export const deleteSkillContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/skills',
  query: deleteSkillQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

const skillIdParamsSchema = z
  .object({
    id: z.string().min(1, 'Skill id is required'),
  })
  .strict()

const upsertSkillMemberBodySchema = z
  .object({
    userId: z.string().min(1, 'User id is required'),
  })
  .strict()

const removeSkillMemberQuerySchema = z
  .object({
    userId: z.string().min(1, 'User id is required'),
  })
  .strict()

export const listSkillMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/skills/[id]/members',
  params: skillIdParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      editors: z.array(skillEditorSchema),
    }),
  },
})

export const upsertSkillMemberContract = defineRouteContract({
  method: 'POST',
  path: '/api/skills/[id]/members',
  params: skillIdParamsSchema,
  body: upsertSkillMemberBodySchema,
  response: {
    mode: 'json',
    status: [200, 201],
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const removeSkillMemberContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/skills/[id]/members',
  params: skillIdParamsSchema,
  query: removeSkillMemberQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})
